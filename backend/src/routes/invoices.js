const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');
const { query } = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { recognizeInvoice, toMoney } = require('../utils/ocr');
const { decodeOriginalName } = require('../utils/upload');

const router = express.Router();
router.use(authRequired);

const ALLOWED_EXT = ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.pdf', '.ofd'];

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    // 按年月分目录存放，便于宿主机侧管理与备份
    // 注意：此处同步异常若直接抛出会导致进程崩溃（502），必须经 cb(err) 返回
    try {
      const ym = new Date().toISOString().slice(0, 7);
      const dir = path.join(config.uploadDir, 'invoices', ym);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    } catch (e) {
      cb(new Error('上传目录不可写：' + e.message + '（请检查宿主机 data/uploads 目录权限）'));
    }
  },
  filename: (req, file, cb) => {
    try {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    } catch (e) {
      cb(e);
    }
  }
});

const upload = multer({
  storage,
  limits: { fileSize: config.maxUploadMb * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    // 修正中文文件名乱码（必须在入库/存原名之前）
    file.originalname = decodeOriginalName(file.originalname);
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) return cb(new Error(`不支持的文件类型 ${ext}，仅支持图片/PDF/OFD`));
    cb(null, true);
  }
});

// 上传发票附件 -> OCR -> 查重
// 草稿/驳回：正常编辑；审批中/财务审核：追加后随原流程处理；
// 待付款/已付款/已归档：追加后进入财务“追加发票申请”复核，同意后才正式入单。
const UPLOAD_EDIT = ['draft', 'rejected'];
// 已归档申请不允许再追加发票：归档后台账必须保持不可变，更正需另走更正流程
const UPLOAD_APPEND = ['approving', 'finance_review', 'approved', 'paid'];
const FINANCE_APPEND = ['approved', 'paid'];
// 只有草稿/被驳回的申请允许修改或删除发票
const INVOICE_EDITABLE = ['draft', 'rejected'];

router.post('/upload', upload.single('file'), async (req, res) => {
  const discard = () => req.file ? fs.promises.unlink(req.file.path).catch(() => {}) : Promise.resolve();
  const { application_id } = req.body || {};
  const appendReason = String(req.body?.append_reason || '').trim();
  const app = (await query('SELECT * FROM applications WHERE id = ?', [application_id]))[0];
  if (!app) { await discard(); return res.status(404).json({ error: '申请不存在' }); }
  if (app.applicant_id !== req.user.id) {
    await discard();
    return res.status(403).json({ error: '只能为自己的申请上传发票' });
  }
  const appended = UPLOAD_APPEND.includes(app.status) ? 1 : 0;
  if (!UPLOAD_EDIT.includes(app.status) && !appended) {
    await discard();
    return res.status(400).json({ error: '当前状态不可上传发票（仅"已撤回"的申请不可追加）' });
  }
  if (appended && !appendReason) {
    await discard();
    return res.status(400).json({ error: '追加发票必须填写追加理由' });
  }

  const rel = path.relative(config.uploadDir, req.file.path).replace(/\\/g, '/');
  const ocr = await recognizeInvoice(req.file.path, req.file.originalname);
  const f = ocr.fields;

  // 追加发票发现重复时直接拒绝并删除文件，不写数据库；追加时连本申请内同号发票也检查
  let dup = false;
  let dupApps = [];
  if (f.invoice_no) {
    const rows = await query(
      `SELECT i.id, a.app_no FROM invoices i JOIN applications a ON a.id = i.application_id
       WHERE i.invoice_no = ? AND a.status NOT IN ('rejected','cancelled')
         AND (? = 1 OR i.application_id <> ?)`,
      [f.invoice_no, appended, app.id]
    );
    dup = rows.length > 0;
    dupApps = [...new Set(rows.map(r => r.app_no))];
  }

  if (appended && dup) {
    await discard();
    await audit(req, 'reject_duplicate_append', 'application', app.id,
      { file: req.file.originalname, invoice_no: f.invoice_no, duplicated_in: dupApps });
    return res.status(409).json({
      error: `发票号码 ${f.invoice_no} 已存在于申请 ${dupApps.join('、')}，禁止重复追加。本次上传未保存，请重新上传新的发票。`
    });
  }

  const needsFinanceReview = appended && FINANCE_APPEND.includes(app.status);
  const appendStatus = needsFinanceReview ? 'pending' : 'none';
  let r;
  try {
    r = await query(
      `INSERT INTO invoices(application_id, invoice_no, invoice_date, seller, buyer, amount, tax_amount,
         file_path, original_name, file_type, ocr_status, ocr_raw, dup_flag, added_after_submit,
         append_reason, append_status, append_requested_at, dedup_key)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        app.id, f.invoice_no || '', f.invoice_date || null, f.seller || '', f.buyer || '',
        toMoney(f.amount), toMoney(f.tax_amount), rel, req.file.originalname,
        path.extname(req.file.originalname).slice(1).toLowerCase(),
        ocr.status, ocr.raw || '', dup ? 1 : 0, appended,
        appended ? appendReason : '', appendStatus, appended ? new Date() : null,
        // 草稿阶段不占用号码（允许先上传后修正）；提交/追加时占用，唯一索引兜底并发重复
        appended ? (f.invoice_no || null) : null
      ]
    );
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      await discard();
      return res.status(409).json({ error: `发票号码 ${f.invoice_no} 已被其他申请占用，禁止重复上传` });
    }
    throw e;
  }
  await audit(req, needsFinanceReview ? 'request_append_invoice' : (appended ? 'append_invoice' : 'upload_invoice'),
    'application', app.id,
    { file: req.file.originalname, invoice_no: f.invoice_no, ocr: ocr.status, appended,
      reason: appendReason, needs_finance_review: !!needsFinanceReview });
  const row = (await query('SELECT * FROM invoices WHERE id = ?', [r.insertId]))[0];
  res.json({
    invoice: row,
    requires_finance_review: !!needsFinanceReview,
    message: needsFinanceReview
      ? '追加发票申请已提交，待财务复核同意后才会加入该申请'
      : (appended ? '发票已追加，将随当前审批流程一并处理' : '发票已上传'),
    warning: !f.invoice_no
      ? '未识别到发票号码：提交前必须在发票列表中补录号码，否则该申请无法提交'
      : (dup ? '发票号码与其他申请重复，涉嫌重复报销，提交时将被拦截' : null)
  });
});

// 财务“追加发票申请”待复核列表（只含审批完成/已付款/已归档单据的追加）
router.get('/supplements/pending', requireRole('finance', 'admin'), async (req, res) => {
  const list = await query(
    `SELECT i.id, i.invoice_no, i.invoice_date, i.seller, i.amount, i.original_name,
            i.append_reason, i.append_requested_at,
            a.id AS application_id, a.app_no, a.title, a.status AS application_status,
            u.name AS applicant_name
     FROM invoices i
     JOIN applications a ON a.id = i.application_id
     JOIN users u ON u.id = a.applicant_id
     WHERE i.append_status = 'pending'
       AND (?=1 OR a.finance_scope='hq' OR a.finance_scope IS NULL)
     ORDER BY i.append_requested_at ASC, i.id ASC`,
    [req.user.roles.includes('admin') ? 1 : 0]
  );
  res.json({ list });
});

// 同意追加：发票正式进入申请单，计入发票金额、打包下载等
router.post('/supplements/:id/approve', requireRole('finance', 'admin'), async (req, res) => {
  const inv = (await query(
    `SELECT i.*, a.app_no, a.status AS app_status, a.finance_scope FROM invoices i JOIN applications a ON a.id = i.application_id
     WHERE i.id = ? AND i.append_status = 'pending'`, [req.params.id]
  ))[0];
  if (!inv) return res.status(404).json({ error: '追加发票申请不存在或已处理' });
  if (inv.finance_scope === 'branch' && !req.user.roles.includes('admin')) {
    return res.status(403).json({ error: '总公司财务不能处理分公司申请的追加发票' });
  }
  if (inv.app_status === 'archived') {
    return res.status(409).json({ error: '该申请已归档，不能再变更发票台账' });
  }

  // 防止等待复核期间，同号发票已被其它单据占用
  if (inv.invoice_no) {
    const dups = await query(
      `SELECT a.app_no FROM invoices i JOIN applications a ON a.id = i.application_id
       WHERE i.invoice_no = ? AND i.id <> ? AND a.status NOT IN ('rejected','cancelled')`,
      [inv.invoice_no, inv.id]
    );
    if (dups.length) {
      return res.status(409).json({
        error: `发票号码 ${inv.invoice_no} 已存在于 ${dups.map(d => d.app_no).join('、')}，不能同意追加，请驳回该申请`
      });
    }
  }

  const approved = await query(
    `UPDATE invoices SET append_status='approved', append_reviewed_by=?, append_reviewed_at=NOW(),
       append_review_comment=?, dup_flag=0 WHERE id=? AND append_status='pending'`,
    [req.user.id, String(req.body?.comment || '').trim(), inv.id]
  );
  if (approved.affectedRows !== 1) {
    return res.status(409).json({ error: '该追加申请已被其他财务处理，请刷新列表' });
  }
  await audit(req, 'approve_append_invoice', 'invoice', inv.id,
    { app_no: inv.app_no, invoice_no: inv.invoice_no, reason: inv.append_reason });
  res.json({ ok: true });
});

// 驳回追加：删除发票记录与磁盘原文件，员工可重新上传新的发票
router.post('/supplements/:id/reject', requireRole('finance', 'admin'), async (req, res) => {
  const comment = String(req.body?.comment || '').trim();
  if (!comment) return res.status(400).json({ error: '驳回追加发票必须填写驳回原因' });
  const inv = (await query(
    `SELECT i.*, a.app_no, a.finance_scope FROM invoices i JOIN applications a ON a.id = i.application_id
     WHERE i.id = ? AND i.append_status = 'pending'`, [req.params.id]
  ))[0];
  if (!inv) return res.status(404).json({ error: '追加发票申请不存在或已处理' });
  if (inv.finance_scope === 'branch' && !req.user.roles.includes('admin')) {
    return res.status(403).json({ error: '总公司财务不能处理分公司申请的追加发票' });
  }

  await query('UPDATE expense_items SET invoice_id = NULL WHERE invoice_id = ?', [inv.id]);
  await query("DELETE FROM invoices WHERE id = ? AND append_status = 'pending'", [inv.id]);
  await fs.promises.unlink(path.join(config.uploadDir, inv.file_path)).catch(() => {});
  await audit(req, 'reject_append_invoice', 'application', inv.application_id,
    { app_no: inv.app_no, invoice_no: inv.invoice_no, file: inv.original_name,
      append_reason: inv.append_reason, reject_reason: comment, file_deleted: true });
  res.json({ ok: true });
});

// 手动修正发票信息（OCR 失败或不准确时）
router.put('/:id', async (req, res) => {
  const inv = (await query('SELECT * FROM invoices WHERE id = ?', [req.params.id]))[0];
  if (!inv) return res.status(404).json({ error: '发票不存在' });
  const app = (await query('SELECT * FROM applications WHERE id = ?', [inv.application_id]))[0];
  const isFinance = req.user.roles.includes('admin')
    || (req.user.roles.includes('finance') && (app.finance_scope || 'hq') === 'hq');
  if (app.applicant_id !== req.user.id && !isFinance) return res.status(403).json({ error: '无权修改' });
  const fullyEditable = INVOICE_EDITABLE.includes(app.status);
  // 审批中/待出纳：仅财务可修正 OCR 识别字段，发票号码与金额冻结，防止审批后改动关键要素
  const financeOcrFix = isFinance && ['approving', 'finance_review'].includes(app.status);
  if (!fullyEditable && !financeOcrFix) {
    return res.status(409).json({
      error: '该申请的发票信息已冻结：请在草稿/被驳回状态下修改，付款后如需更正请联系财务走更正流程'
    });
  }
  const b = req.body || {};
  const invoiceNo = fullyEditable ? (b.invoice_no || '').trim() : inv.invoice_no;
  let dup = false;
  if (invoiceNo) {
    const rows = await query(
      `SELECT i.id FROM invoices i JOIN applications a ON a.id = i.application_id
       WHERE i.invoice_no = ? AND a.status NOT IN ('rejected','cancelled') AND i.id <> ?`,
      [invoiceNo, inv.id]
    );
    dup = rows.length > 0;
  }
  // 部分更新：未提交的字段保持原值，避免只补录号码时清空 OCR 已识别的其他信息
  const invoiceDate = b.invoice_date !== undefined ? (b.invoice_date || null) : inv.invoice_date;
  const seller = b.seller !== undefined ? String(b.seller || '') : inv.seller;
  const buyer = b.buyer !== undefined ? String(b.buyer || '') : inv.buyer;
  const amount = fullyEditable
    ? (b.amount !== undefined ? (b.amount === '' || b.amount === null ? null : toMoney(parseFloat(b.amount))) : inv.amount)
    : inv.amount;
  const taxAmount = b.tax_amount !== undefined
    ? (b.tax_amount === '' || b.tax_amount === null ? null : toMoney(parseFloat(b.tax_amount)))
    : inv.tax_amount;
  await query(
    'UPDATE invoices SET invoice_no=?, invoice_date=?, seller=?, buyer=?, amount=?, tax_amount=?, dup_flag=? WHERE id=?',
    [invoiceNo, invoiceDate, seller, buyer, amount, taxAmount, dup ? 1 : 0, inv.id]
  );
  await audit(req, 'update_invoice', 'invoice', inv.id,
    { invoice_no: invoiceNo, dup, frozen_fields_kept: fullyEditable ? false : true,
      before: { invoice_no: inv.invoice_no, amount: inv.amount, seller: inv.seller } });
  res.json({ invoice: (await query('SELECT * FROM invoices WHERE id = ?', [inv.id]))[0] });
});

// 删除发票（仅申请人本人；已归档/已撤回不可删除）
router.delete('/:id', async (req, res) => {
  const inv = (await query('SELECT * FROM invoices WHERE id = ?', [req.params.id]))[0];
  if (!inv) return res.status(404).json({ error: '发票不存在' });
  const app = (await query('SELECT * FROM applications WHERE id = ?', [inv.application_id]))[0];
  if (app.applicant_id !== req.user.id) return res.status(403).json({ error: '无权删除' });
  if (!INVOICE_EDITABLE.includes(app.status)) {
    return res.status(409).json({ error: '申请已进入审批或付款流程，发票不可删除；如需更正请先撤回或由审批人驳回' });
  }
  // 清除报销明细行的关联
  await query('UPDATE expense_items SET invoice_id = NULL WHERE invoice_id = ?', [inv.id]);
  await query('DELETE FROM invoices WHERE id = ?', [inv.id]);
  const abs = path.join(config.uploadDir, inv.file_path);
  fs.promises.unlink(abs).catch(() => {});
  await audit(req, 'delete_invoice', 'invoice', inv.id, { invoice_no: inv.invoice_no });
  res.json({ ok: true });
});

// 发票查重查询（按号码/销售方/申请单号）
router.get('/search', async (req, res) => {
  const kw = (`${req.query.q || ''}`).trim();
  if (!kw) return res.json({ list: [] });
  const like = `%${kw}%`;
  // 数据隔离：财务/出纳/审批人/管理员可全量查重；普通申请人只能查自己申请下的发票
  const privileged = req.user.roles.some(r => ['finance', 'cashier', 'admin', 'approver'].includes(r));
  let sql = `SELECT i.id, i.invoice_no, i.invoice_date, i.seller, i.amount, i.dup_flag, i.print_count,
            a.id AS application_id, a.app_no, a.status, u.name AS applicant_name
     FROM invoices i
     JOIN applications a ON a.id = i.application_id
     JOIN users u ON u.id = a.applicant_id
     WHERE (i.invoice_no LIKE ? OR i.seller LIKE ? OR a.app_no LIKE ?)`;
  const params = [like, like, like];
  if (!privileged) {
    sql += ' AND a.applicant_id = ?';
    params.push(req.user.id);
  } else if (!req.user.roles.includes('admin') && req.user.roles.some(r => ['finance', 'cashier'].includes(r))) {
    // 总公司出纳/财务的查重结果不包含分公司单据；管理员保留全局核查能力。
    sql += " AND (a.finance_scope='hq' OR a.finance_scope IS NULL)";
  }
  sql += ' ORDER BY i.id DESC LIMIT 100';
  const list = await query(sql, params);
  res.json({ list, scope: privileged ? 'all' : 'mine' });
});

module.exports = router;
