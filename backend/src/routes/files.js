const express = require('express');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const archiver = require('archiver');
const config = require('../config');
const { query } = require('../db');
const { authRequired } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { contentDisposition, decodeOriginalName } = require('../utils/upload');
const { renderApplicationSheetPng } = require('../utils/sheetSvg');
const engine = require('../services/approvalEngine');

const router = express.Router();
router.use(authRequired);

// 签发短期文件下载票据（scope=file，仅 GET 可用）。
// 前端先取票据再拼 URL，正式登录 JWT 不再进入浏览器历史、Referer 与 Nginx access log。
router.post('/ticket', async (req, res) => {
  const ticket = jwt.sign(
    { uid: req.user.id, ver: Number(req.user.token_version || 0), scope: 'file' },
    config.jwtSecret,
    { expiresIn: config.fileTicketExpiresIn }
  );
  res.json({ ticket, expires_in: config.fileTicketExpiresIn });
});

const OTHER_LIMIT = 20 * 1024 * 1024;
const otherStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      const dir = path.join(config.uploadDir, 'payment-other', new Date().toISOString().slice(0, 7));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    } catch (e) {
      cb(new Error('上传目录不可写：' + e.message));
    }
  },
  filename: (req, file, cb) => {
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${path.extname(file.originalname).toLowerCase()}`);
  }
});
const otherUpload = multer({
  storage: otherStorage,
  limits: { fileSize: OTHER_LIMIT, files: 20 },
  fileFilter: (req, file, cb) => {
    file.originalname = decodeOriginalName(file.originalname);
    cb(null, true);
  }
});
function otherUploadMiddleware(req, res, next) {
  otherUpload.array('files', 20)(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? '单个附件不能超过 20MB' : (err.message || '附件上传失败');
      return res.status(400).json({ error: msg });
    }
    next();
  });
}
function cleanupUploaded(files = []) {
  for (const f of files) fs.promises.unlink(f.path).catch(() => {});
}

// 发票/凭证文件下载：申请人本人、该单审批链成员、财务、管理员可访问
router.get('/invoice/:id', async (req, res) => {
  const inv = (await query('SELECT * FROM invoices WHERE id = ?', [req.params.id]))[0];
  if (!inv) return res.status(404).json({ error: '文件不存在' });
  const app = (await query('SELECT * FROM applications WHERE id = ?', [inv.application_id]))[0];
  if (inv.append_status === 'staged' && app?.applicant_id !== req.user.id) {
    return res.status(403).json({ error: '暂存发票仅申请人本人可访问' });
  }
  if (!(await canAccess(app, req.user))) return res.status(403).json({ error: '无权访问该文件' });
  sendStored(res, inv.file_path, inv.original_name, req.query.download === '1');
});

// 通用附件下载（报销源表、明细凭证、付款申请其他附件）
router.get('/attachment/:id', async (req, res) => {
  const att = (await query('SELECT * FROM attachments WHERE id = ?', [req.params.id]))[0];
  if (!att) return res.status(404).json({ error: '文件不存在' });
  const app = (await query('SELECT * FROM applications WHERE id = ?', [att.application_id]))[0];
  if (!(await canAccess(app, req.user))) return res.status(403).json({ error: '无权访问该文件' });
  sendStored(res, att.file_path, att.original_name, req.query.download === '1');
});

// 付款申请“其他附件”：不限类型，不做 OCR；同一申请合计不超过 20MB。
router.post('/application/:id/other-attachments', otherUploadMiddleware, async (req, res) => {
  const files = req.files || [];
  const app = (await query('SELECT * FROM applications WHERE id = ?', [req.params.id]))[0];
  if (!files.length) return res.status(400).json({ error: '请选择要上传的附件' });
  if (!app || app.type !== 'payment' || app.applicant_id !== req.user.id) {
    cleanupUploaded(files);
    return res.status(404).json({ error: '付款申请不存在' });
  }
  if (!['draft', 'rejected', 'cancelled'].includes(app.status)) {
    cleanupUploaded(files);
    return res.status(400).json({ error: '当前状态不可修改其他附件' });
  }
  const used = (await query(
    "SELECT COALESCE(SUM(file_size),0) AS total FROM attachments WHERE application_id = ? AND kind = 'other'", [app.id]
  ))[0].total;
  const incoming = files.reduce((s, f) => s + f.size, 0);
  if (Number(used) + incoming > OTHER_LIMIT) {
    cleanupUploaded(files);
    return res.status(400).json({ error: '其他附件合计大小不能超过 20MB，请删除部分附件或压缩后重试' });
  }
  try {
    for (const f of files) {
      const rel = path.relative(config.uploadDir, f.path).replace(/\\/g, '/');
      await query(
        "INSERT INTO attachments(application_id, item_id, file_path, original_name, file_size, kind) VALUES(?, NULL, ?, ?, ?, 'other')",
        [app.id, rel, f.originalname, f.size]
      );
    }
  } catch (e) {
    cleanupUploaded(files);
    throw e;
  }
  await audit(req, 'upload_other_attachment', 'application', app.id,
    { app_no: app.app_no, files: files.map(f => f.originalname), size: incoming });
  res.json({
    list: await query("SELECT * FROM attachments WHERE application_id = ? AND kind = 'other' ORDER BY id", [app.id]),
    total_size: Number(used) + incoming
  });
});

// 删除其他附件或报销明细凭证（仅申请人、草稿/驳回/撤回状态）
router.delete('/attachment/:id', async (req, res) => {
  const att = (await query("SELECT * FROM attachments WHERE id = ? AND kind IN ('other','voucher','item')", [req.params.id]))[0];
  if (!att) return res.status(404).json({ error: '附件不存在' });
  const app = (await query('SELECT * FROM applications WHERE id = ?', [att.application_id]))[0];
  if (!app || app.applicant_id !== req.user.id) return res.status(403).json({ error: '无权删除该附件' });
  if (!['draft', 'rejected', 'cancelled'].includes(app.status)) return res.status(400).json({ error: '当前状态不可删除附件' });
  await query('DELETE FROM attachments WHERE id = ?', [att.id]);
  await query('UPDATE expense_items SET attachment_id=NULL WHERE attachment_id=?', [att.id]);
  fs.promises.unlink(path.join(config.uploadDir, att.file_path)).catch(() => {});
  await audit(req, 'delete_other_attachment', 'attachment', att.id, { app_no: app.app_no, file: att.original_name, kind: att.kind });
  res.json({ ok: true });
});

// 一键打包下载发票/报销单：发票与随单单据分文件夹；发票保留原始上传文件名。
router.get('/application/:id/zip', async (req, res) => {
  const app = (await query('SELECT * FROM applications WHERE id = ?', [req.params.id]))[0];
  if (!app) return res.status(404).json({ error: '申请不存在' });
  if (!(await canAccess(app, req.user))) return res.status(403).json({ error: '无权下载该申请的文件' });

  const invoices = await query(
    "SELECT id, file_path, original_name FROM invoices WHERE application_id = ? AND append_status NOT IN ('pending','staged') ORDER BY id",
    [app.id]
  );
  const vouchers = await query(
    `SELECT id, file_path, original_name FROM attachments
     WHERE application_id=? AND kind IN ('voucher','item') ORDER BY id`, [app.id]
  );
  const sheetRow = (await query('SELECT data FROM application_expense_sheets WHERE application_id = ?', [app.id]))[0];
  const sheetData = sheetRow ? (typeof sheetRow.data === 'string' ? JSON.parse(sheetRow.data) : sheetRow.data) : null;
  const hasSheet = app.type === 'payment' || (sheetData != null && (Array.isArray(sheetData) ? sheetData.length > 0 : true));
  if (!invoices.length && !vouchers.length && !hasSheet) return res.status(404).json({ error: '该申请没有可打包的发票或单据' });

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', contentDisposition(`${app.app_no}_发票及单据.zip`, 'attachment'));

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('warning', (err) => console.warn('[zip]', err.message));
  archive.on('error', (err) => {
    console.error('[zip] failed:', err.message);
    res.destroy(err);
  });
  archive.pipe(res);

  const root = path.resolve(config.uploadDir);
  let invoiceFiles = 0;
  for (const inv of invoices) {
    const abs = path.resolve(root, inv.file_path);
    if (!abs.startsWith(root) || !fs.existsSync(abs)) continue;
    const original = String(inv.original_name || path.basename(inv.file_path) || '发票文件')
      .replace(/[\\/\r\n]/g, '_');
    archive.file(abs, { name: `发票/${original || '发票文件'}` });
    invoiceFiles++;
  }

  for (const v of vouchers) {
    const abs = path.resolve(root, v.file_path);
    if (!abs.startsWith(root) || !fs.existsSync(abs)) continue;
    const original = String(v.original_name || path.basename(v.file_path) || '凭证文件').replace(/[\\/\r\n]/g, '_');
    archive.file(abs, { name: `凭证/${original}` });
  }

  let sheetAdded = false;
  if (hasSheet) {
    // 报销单可能为多张（数组），逐张生成 PNG；付款申请书仍为单张
    const sheetList = app.type === 'expense'
      ? (sheetData == null ? [] : (Array.isArray(sheetData) ? sheetData : [sheetData]))
      : [sheetData];
    const folder = app.type === 'expense' ? '费用报销单' : '付款申请书';
    const base = app.type === 'expense' ? '费用报销单' : '付款申请书';
    for (let i = 0; i < sheetList.length; i++) {
      const png = await renderApplicationSheetPng(app, sheetList[i]);
      const suffix = sheetList.length > 1 ? `-${i + 1}` : '';
      archive.append(png, { name: `${folder}/${base}-${app.app_no}${suffix}.png` });
      sheetAdded = true;
    }
  }

  await audit(req, 'download_invoice_sheet_zip', 'application', app.id,
    { app_no: app.app_no, invoices: invoices.length, vouchers: vouchers.length, invoice_files: invoiceFiles, sheet: sheetAdded });
  await archive.finalize();
});

async function canAccess(app, user) {
  if (!app) return false;
  if (app.applicant_id === user.id) return true;
  if (user.roles.includes('admin')) return true;
  if ((app.finance_scope || 'hq') === 'hq' && user.roles.some(r => ['cashier', 'finance'].includes(r))) return true;
  if (app.finance_scope === 'branch' && user.roles.includes('branch_finance')) {
    const financeSteps = await query(
      'SELECT node_type, approver_id, acted_by, role_required FROM approval_steps WHERE application_id=?', [app.id]);
    if (engine.branchFinanceCanAccess(app, financeSteps, user)) return true;
  }
  const rows = await query(
    'SELECT id FROM approval_steps WHERE application_id = ? AND (approver_id = ? OR original_approver_id = ? OR acted_by = ?) LIMIT 1',
    [app.id, user.id, user.id, user.id]
  );
  return rows.length > 0;
}

function sendStored(res, relPath, originalName, forceDownload = false) {
  const root = path.resolve(config.uploadDir);
  const abs = path.resolve(root, relPath);
  if (!abs.startsWith(root) || !fs.existsSync(abs)) {
    return res.status(404).json({ error: '文件已丢失' });
  }
  res.setHeader('Content-Disposition', contentDisposition(originalName, forceDownload ? 'attachment' : 'inline'));
  res.sendFile(abs);
}

module.exports = router;
