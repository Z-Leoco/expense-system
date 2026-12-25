const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');
const { query, getConn } = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const { audit, auditTx } = require('../middleware/audit');
const { recognizeInvoice, toMoney } = require('../utils/ocr');
const { decodeOriginalName } = require('../utils/upload');
const { normalizeExpenseSheets } = require('../utils/formSheet');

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

// 提交后的追加发票仅接受 PDF；一次多选后先暂存，点击“提交发票”才冻结。
const appendUpload = multer({
  storage,
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 20 },
  fileFilter: (req, file, cb) => {
    file.originalname = decodeOriginalName(file.originalname);
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext !== '.pdf') return cb(new Error('追加发票仅支持 .pdf 文件'));
    cb(null, true);
  }
});

function cleanupFiles(files = []) {
  return Promise.all(files.map(f => fs.promises.unlink(f.path).catch(() => {})));
}

function appendUploadMiddleware(req, res, next) {
  appendUpload.array('files', 20)(req, res, async err => {
    if (!err) return next();
    await cleanupFiles(req.files || []);
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? `单个 PDF 不能超过 ${config.maxUploadMb}MB`
      : (['LIMIT_FILE_COUNT', 'LIMIT_UNEXPECTED_FILE'].includes(err.code)
        ? '一次最多上传 20 个 PDF 文件' : err.message);
    res.status(400).json({ error: message || '发票上传失败' });
  });
}

function normalizeInvoiceInput(raw = {}) {
  const invoiceNo = String(raw.invoice_no || '').trim();
  const appendReason = String(raw.append_reason || '').trim();
  const invoiceDate = raw.invoice_date ? String(raw.invoice_date).slice(0, 10) : null;
  const seller = String(raw.seller || '').trim().slice(0, 200);
  const buyer = String(raw.buyer || '').trim().slice(0, 200);
  const amount = toMoney(raw.amount);
  const taxAmount = toMoney(raw.tax_amount);
  // 与发票号码一致：开票日期、价税合计、销售方、购买方均为必填，避免 OCR 漏识别后空值直接进入正式台账。
  if (!invoiceNo) return { error: '发票号码不能为空，请核对 OCR 结果后补录' };
  if (invoiceNo.length > 40) return { error: '发票号码不能超过 40 个字符' };
  if (!invoiceDate) return { error: `发票 ${invoiceNo} 的开票日期不能为空，请补录` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) return { error: '开票日期格式应为 YYYY-MM-DD' };
  if (!seller) return { error: `发票 ${invoiceNo} 的销售方不能为空，请补录` };
  if (!buyer) return { error: `发票 ${invoiceNo} 的购买方不能为空，请补录` };
  if (amount === null || amount <= 0) return { error: `发票 ${invoiceNo} 的价税合计必须填写且大于 0` };
  // 税额已含在价税合计内，非必填；提供了但无法解析时才报错
  if (![null, undefined, ''].includes(raw.tax_amount) && taxAmount === null) return { error: `发票 ${invoiceNo} 的税额无效` };
  if (!appendReason) return { error: `发票 ${invoiceNo} 必须填写追加理由` };
  if (appendReason.length > 500) return { error: '追加理由不能超过 500 个字符' };
  return {
    invoice_no: invoiceNo,
    invoice_date: invoiceDate,
    seller,
    buyer,
    amount,
    tax_amount: taxAmount,
    append_reason: appendReason
  };
}

// 上传发票附件 -> OCR -> 查重
// 草稿/驳回/撤回：正常编辑；审批中/财务审核：追加后随原流程处理；
// 待付款/已付款/已归档：追加后进入财务“追加发票申请”复核，同意后才正式入单。
const UPLOAD_EDIT = ['draft', 'rejected', 'cancelled'];
// 提交后的在途及已归档申请均可追加；撤回单不可追加。
const UPLOAD_APPEND = ['approving', 'finance_review', 'approved', 'paid', 'archived'];
const FINANCE_APPEND = ['approved', 'paid', 'archived'];
// 只有草稿/被驳回/已撤回的申请允许修改或删除发票
const INVOICE_EDITABLE = ['draft', 'rejected', 'cancelled'];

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
  if (appended) {
    await discard();
    return res.status(409).json({ error: '请刷新页面后使用新版“追加发票”：仅 PDF，可多选，核对后点击提交发票' });
  }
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
         file_path, original_name, file_type, ocr_status, ocr_confidence, ocr_raw, dup_flag, added_after_submit,
         append_reason, append_status, append_requested_at, dedup_key)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        app.id, f.invoice_no || '', f.invoice_date || null, f.seller || '', f.buyer || '',
        toMoney(f.amount), toMoney(f.tax_amount), rel, req.file.originalname,
        path.extname(req.file.originalname).slice(1).toLowerCase(),
        ocr.status, ocr.confidence || null, ocr.raw || '', dup ? 1 : 0, appended,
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

// 追加发票第一步：批量上传 PDF 并 OCR，仅保存为暂存状态，不占号、不进入正式台账。
router.post('/append-upload', appendUploadMiddleware, async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: '请选择要上传的 PDF 发票' });
  const applicationId = Number(req.body?.application_id);
  const app = (await query('SELECT * FROM applications WHERE id=?', [applicationId]))[0];
  if (!app) { await cleanupFiles(files); return res.status(404).json({ error: '申请不存在' }); }
  if (app.applicant_id !== req.user.id) {
    await cleanupFiles(files);
    return res.status(403).json({ error: '只能为自己的申请追加发票' });
  }
  if (!UPLOAD_APPEND.includes(app.status)) {
    await cleanupFiles(files);
    return res.status(409).json({ error: '当前状态不可追加发票；草稿/驳回单请在编辑页上传' });
  }

  const conn = await getConn();
  try {
    const recognized = [];
    for (const file of files) {
      const ocr = await recognizeInvoice(file.path, file.originalname);
      recognized.push({ file, ocr });
    }
    await conn.beginTransaction();
    for (const { file, ocr } of recognized) {
      const f = ocr.fields;
      const rel = path.relative(config.uploadDir, file.path).replace(/\\/g, '/');
      await conn.query(
        `INSERT INTO invoices(application_id, invoice_no, invoice_date, seller, buyer, amount, tax_amount,
          file_path, original_name, file_size, file_type, ocr_status, ocr_confidence, ocr_raw, dup_flag,
          added_after_submit, append_reason, append_status, append_requested_at, dedup_key)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,1,'','staged',NULL,NULL)`,
        [app.id, f.invoice_no || '', f.invoice_date || null, f.seller || '', f.buyer || '',
         toMoney(f.amount), toMoney(f.tax_amount), rel, file.originalname, file.size,
         path.extname(file.originalname).slice(1).toLowerCase(), ocr.status, ocr.confidence || null, ocr.raw || '']
      );
    }
    await auditTx(conn, req, 'stage_append_invoices', 'application', app.id,
      { app_no: app.app_no, files: files.map(f => f.originalname), count: files.length });
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    await cleanupFiles(files);
    throw e;
  } finally {
    conn.release();
  }
  const list = await query(
    "SELECT * FROM invoices WHERE application_id=? AND append_status='staged' ORDER BY id", [app.id]);
  res.json({ list, message: `已暂存 ${files.length} 个 PDF，请核对并修改识别信息，确认后点击“提交发票”` });
});

// 追加发票第二步：一次性提交本批暂存发票；成功后才冻结并进入原流程或财务复核。
router.post('/supplements/submit', async (req, res) => {
  const applicationId = Number(req.body?.application_id);
  const inputs = Array.isArray(req.body?.invoices) ? req.body.invoices : [];
  if (!inputs.length || inputs.length > 20) return res.status(400).json({ error: '请提交 1～20 张暂存发票' });
  const ids = inputs.map(i => Number(i.id));
  if (ids.some(id => !Number.isInteger(id) || id <= 0) || new Set(ids).size !== ids.length) {
    return res.status(400).json({ error: '暂存发票参数无效' });
  }
  const normalized = inputs.map(normalizeInvoiceInput);
  const invalid = normalized.find(n => n.error);
  if (invalid) return res.status(400).json({ error: invalid.error });
  const invoiceNos = normalized.map(n => n.invoice_no);
  if (new Set(invoiceNos).size !== invoiceNos.length) {
    return res.status(409).json({ error: '本批暂存发票中存在相同发票号码，请核对后再提交' });
  }

  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const [appRows] = await conn.query('SELECT * FROM applications WHERE id=? FOR UPDATE', [applicationId]);
    const app = appRows[0];
    if (!app || app.applicant_id !== req.user.id) {
      await conn.rollback(); return res.status(404).json({ error: '申请不存在或无权操作' });
    }
    if (!UPLOAD_APPEND.includes(app.status)) {
      await conn.rollback(); return res.status(409).json({ error: '申请状态已变化，当前不可提交追加发票' });
    }
    const [staged] = await conn.query(
      "SELECT * FROM invoices WHERE application_id=? AND id IN (?) AND append_status='staged' FOR UPDATE",
      [app.id, ids]);
    if (staged.length !== ids.length) {
      await conn.rollback(); return res.status(409).json({ error: '部分暂存发票已提交或删除，请刷新后重试' });
    }
    const [dups] = await conn.query(
      `SELECT DISTINCT i.invoice_no, a.app_no FROM invoices i
       JOIN applications a ON a.id=i.application_id
       WHERE i.invoice_no IN (?) AND i.id NOT IN (?) AND i.append_status<>'staged'
         AND a.status NOT IN ('rejected','cancelled')`,
      [invoiceNos, ids]);
    if (dups.length) {
      await conn.rollback();
      return res.status(409).json({
        error: `发票号码重复，禁止提交：${dups.map(d => `${d.invoice_no}（已用于 ${d.app_no}）`).join('、')}`
      });
    }

    const needsFinanceReview = FINANCE_APPEND.includes(app.status);
    const appendStatus = needsFinanceReview ? 'pending' : 'none';

    // 报销申请追加发票：必须随本批发票提交一张费用报销单（用于说明发票金额用途）；付款申请不涉及
    let appendSheet = null;
    if (app.type === 'expense') {
      appendSheet = normalizeExpenseSheets(req.body?.sheet)[0] || null;
      const hasRow = appendSheet && (appendSheet.rows || []).some(r => String(r.purpose || '').trim() && Number(r.amount) > 0);
      if (!appendSheet || !String(appendSheet.dept || '').trim() || !hasRow) {
        await conn.rollback();
        return res.status(400).json({ error: '追加发票需随单填写一张费用报销单：报销部门及至少一行用途和有效金额为必填' });
      }
      if (!String(appendSheet.sig?.applicant || '').trim() || !String(appendSheet.sig?.receiver || '').trim()) {
        await conn.rollback();
        return res.status(400).json({ error: '追加发票的费用报销单中“报销人”和“领款人”均为必填项' });
      }
    }

    for (let i = 0; i < ids.length; i++) {
      const n = normalized[i];
      await conn.query(
        `UPDATE invoices SET invoice_no=?, invoice_date=?, seller=?, buyer=?, amount=?,
          tax_amount = COALESCE(?, tax_amount),
          append_reason=?, append_status=?, append_requested_at=NOW(), dedup_key=?, dup_flag=0,
          added_after_submit=1 WHERE id=? AND append_status='staged'`,
        // 税额非必填：前端未提供时保留 OCR 已识别的税额，不被空值覆盖
        [n.invoice_no, n.invoice_date, n.seller, n.buyer, n.amount, n.tax_amount,
         n.append_reason, appendStatus, n.invoice_no, ids[i]]
      );
    }
    // 将追加发票对应的费用报销单追加到本申请的随单报销单数组（保留历史数据，统一转数组）
    if (appendSheet) {
      const [sheetRows] = await conn.query('SELECT data FROM application_expense_sheets WHERE application_id=? FOR UPDATE', [app.id]);
      const rawData = sheetRows[0]?.data;
      let arr = [];
      if (rawData != null) {
        const parsed = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
        arr = Array.isArray(parsed) ? parsed : [parsed];
      }
      arr.push(appendSheet);
      await conn.query(
        `INSERT INTO application_expense_sheets(application_id, data) VALUES(?,?)
         ON DUPLICATE KEY UPDATE data=VALUES(data), updated_at=NOW()`,
        [app.id, JSON.stringify(arr)]
      );
    }
    await auditTx(conn, req, needsFinanceReview ? 'request_append_invoices' : 'append_invoices',
      'application', app.id, { app_no: app.app_no, invoice_ids: ids, invoice_nos: invoiceNos,
        needs_finance_review: needsFinanceReview, application_status: app.status });
    await conn.commit();
    const list = await query('SELECT * FROM invoices WHERE id IN (?) ORDER BY id', [ids]);
    res.json({ list, requires_finance_review: needsFinanceReview,
      message: needsFinanceReview ? '追加发票已提交，待财务复核' : '发票已提交并随当前审批流程处理' });
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: '发票号码已被其他申请占用，请核对后再提交' });
    throw e;
  } finally {
    conn.release();
  }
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
  // 已归档单允许追加：财务同意后仅新增补充发票，不改写原有审批与付款记录。

  // 防止等待复核期间，同号发票已被其它单据占用
  if (inv.invoice_no) {
    const dups = await query(
      `SELECT a.app_no FROM invoices i JOIN applications a ON a.id = i.application_id
       WHERE i.invoice_no = ? AND i.id <> ? AND i.append_status<>'staged'
         AND a.status NOT IN ('rejected','cancelled')`,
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

// 手动修正发票信息（OCR 失败或不准确时）；暂存追加发票由申请人在提交前自由修改。
router.put('/:id', async (req, res) => {
  const inv = (await query('SELECT * FROM invoices WHERE id = ?', [req.params.id]))[0];
  if (!inv) return res.status(404).json({ error: '发票不存在' });
  const app = (await query('SELECT * FROM applications WHERE id = ?', [inv.application_id]))[0];
  const isFinance = req.user.roles.includes('admin')
    || (req.user.roles.includes('finance') && (app.finance_scope || 'hq') === 'hq');
  if (app.applicant_id !== req.user.id && !isFinance) return res.status(403).json({ error: '无权修改' });
  const stagedEditable = inv.append_status === 'staged' && app.applicant_id === req.user.id;
  if (inv.append_status === 'staged' && !stagedEditable) {
    return res.status(403).json({ error: '暂存发票只能由申请人在提交前修改' });
  }
  const fullyEditable = INVOICE_EDITABLE.includes(app.status) || stagedEditable;
  // 审批中/待出纳：仅财务可修正 OCR 识别字段，发票号码与金额冻结，防止审批后改动关键要素
  const financeOcrFix = !stagedEditable && isFinance && ['approving', 'finance_review'].includes(app.status);
  if (!fullyEditable && !financeOcrFix) {
    return res.status(409).json({
      error: '该申请的发票信息已冻结；如需补充，请重新上传暂存发票并提交追加'
    });
  }
  const b = req.body || {};
  const invoiceNo = fullyEditable ? String(b.invoice_no || '').trim() : inv.invoice_no;
  if (invoiceNo.length > 40) return res.status(400).json({ error: '发票号码不能超过 40 个字符' });
  let dup = false;
  if (invoiceNo) {
    const rows = await query(
      `SELECT i.id FROM invoices i JOIN applications a ON a.id = i.application_id
       WHERE i.invoice_no = ? AND a.status NOT IN ('rejected','cancelled') AND i.id <> ?
         AND i.append_status<>'staged'`,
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
  const appendReason = stagedEditable && b.append_reason !== undefined
    ? String(b.append_reason || '').trim().slice(0, 500) : inv.append_reason;
  const updateResult = await query(
    `UPDATE invoices SET invoice_no=?, invoice_date=?, seller=?, buyer=?, amount=?, tax_amount=?, append_reason=?, dup_flag=?
     WHERE id=?${stagedEditable ? " AND append_status='staged'" : ''}`,
    [invoiceNo, invoiceDate, seller, buyer, amount, taxAmount, appendReason, dup ? 1 : 0, inv.id]
  );
  if (stagedEditable && updateResult.affectedRows !== 1) {
    const current = (await query('SELECT append_status FROM invoices WHERE id=?', [inv.id]))[0];
    if (!current || current.append_status !== 'staged') {
      return res.status(409).json({ error: '该发票已提交或删除，不能继续修改' });
    }
  }
  await audit(req, stagedEditable ? 'update_staged_invoice' : 'update_invoice', 'invoice', inv.id,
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
  if (!INVOICE_EDITABLE.includes(app.status) && inv.append_status !== 'staged') {
    return res.status(409).json({ error: '已提交的发票不可删除；未提交的暂存发票可以删除' });
  }
  // 清除报销明细行的关联
  await query('UPDATE expense_items SET invoice_id = NULL WHERE invoice_id = ?', [inv.id]);
  const deleted = await query(
    `DELETE FROM invoices WHERE id=?${inv.append_status === 'staged' ? " AND append_status='staged'" : ''}`, [inv.id]);
  if (deleted.affectedRows !== 1) return res.status(409).json({ error: '该发票已提交或已删除，请刷新后重试' });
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
     WHERE (i.invoice_no LIKE ? OR i.seller LIKE ? OR a.app_no LIKE ?)
       AND i.append_status<>'staged'`;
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
