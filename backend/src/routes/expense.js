const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const XLSX = require('xlsx');
const config = require('../config');
const { query, getConn, nextNo } = require('../db');
const { authRequired } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { recognizeInvoice, toMoney } = require('../utils/ocr');
const { decodeOriginalName } = require('../utils/upload');
const { normalizeExpenseSheet } = require('../utils/formSheet');

const router = express.Router();
router.use(authRequired);

/* ================= xlsx 解析 ================= */

// Excel 序列号（1900 纪元）转 YYYY-MM-DD
function serialToDate(n) {
  if (typeof n !== 'number' || !(n > 20000 && n < 80000)) return null;
  // 25569 = 1970-01-01 的序列号；Excel 的 1900 闰年 bug 通过该偏移已兼容
  const d = new Date(Math.round((n - 25569) * 86400 * 1000));
  return d.toISOString().slice(0, 10);
}

function normDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return serialToDate(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  const m = s.match(/(\d{4})\s*[年\/\-.]\s*(\d{1,2})\s*[月\/\-.]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  return null;
}

function num(v) {
  if (v == null || v === '') return null;
  const n = parseFloat(String(v).replace(/[,，¥￥\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
function txt(v) { return v == null ? '' : String(v).trim(); }

/**
 * 解析报销单（结构依据：A1主题 / C2部门 / E2报销人 / I2报销时间，
 * 第 3~4 行两级表头，A5 起为明细行，序号列有值的为业务行）
 * 列：A序号 B业务发生时间 C事由 D数量 E单位 F单价 G金额 H专票 I普票 J有收据 K无收据 L备注
 */
function parseExpenseWorkbook(filePath) {
  // 限制解析规模，降低恶意/异常工作簿造成的 CPU 与内存消耗（原型污染/ReDoS 风险面收敛）
  const wb = XLSX.readFile(filePath, { cellDates: false, raw: true, sheetRows: 2000 });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error('工作簿为空');
  const cell = (addr) => (ws[addr] ? ws[addr].v : undefined);

  const title = txt(cell('A1'));
  const department = txt(cell('C2'));
  const applicant = txt(cell('E2'));
  const expenseDate = normDate(cell('I2'));

  const items = [];
  for (let r = 5; r <= 5000; r++) {
    const seq = cell(`A${r}`);
    if (seq == null || seq === '') {
      // 允许中间一个空行（如模板第 40 行），连续空 2 行则认为数据结束
      if (cell(`A${r + 1}`) == null || cell(`A${r + 1}`) === '') break;
      continue;
    }
    if (typeof seq === 'string' && !/^\d+$/.test(seq.trim())) break; // “合计”等文字行
    const invoiced = (num(cell(`H${r}`)) || 0) + (num(cell(`I${r}`)) || 0);
    const uninvoiced = (num(cell(`J${r}`)) || 0) + (num(cell(`K${r}`)) || 0);
    items.push({
      seq: parseInt(seq, 10),
      biz_date: normDate(cell(`B${r}`)),
      reason: txt(cell(`C${r}`)),
      qty: num(cell(`D${r}`)),
      unit: txt(cell(`E${r}`)),
      price: num(cell(`F${r}`)),
      amount: num(cell(`G${r}`)),
      invoiced_amount: invoiced ? Math.round(invoiced * 100) / 100 : null,
      uninvoiced_amount: uninvoiced ? Math.round(uninvoiced * 100) / 100 : null,
      remark: txt(cell(`L${r}`))
    });
  }
  if (!title) throw new Error('未读取到 A1 主题，请确认使用的是标准报销单模板');
  if (!items.length) throw new Error('A5 起未读取到任何明细行（序号列需有值）');
  const total = Math.round(items.reduce((s, i) => s + (i.amount || 0), 0) * 100) / 100;
  return { title, department, applicant, expense_date: expenseDate, items, total };
}

/* ================= multer ================= */

const ALLOWED_ITEM_EXT = ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.pdf', '.ofd', '.heic', '.xls', '.xlsx', '.doc', '.docx', '.zip'];

function makeStorage(subdir) {
  return multer.diskStorage({
    destination: (req, file, cb) => {
      try {
        const ym = new Date().toISOString().slice(0, 7);
        const dir = path.join(config.uploadDir, subdir, ym);
        fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
      } catch (e) {
        cb(new Error('上传目录不可写：' + e.message));
      }
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    }
  });
}

const uploadXlsx = multer({
  storage: makeStorage('expense'),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    file.originalname = decodeOriginalName(file.originalname);
    const ext = path.extname(file.originalname).toLowerCase();
    if (!['.xlsx', '.xls'].includes(ext)) return cb(new Error('仅支持 xlsx / xls 报销单文件'));
    cb(null, true);
  }
});

const uploadItemFile = multer({
  storage: makeStorage('expense-items'),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    file.originalname = decodeOriginalName(file.originalname);
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_ITEM_EXT.includes(ext)) return cb(new Error(`不支持的文件类型 ${ext}`));
    cb(null, true);
  }
});

/* ================= 工具 ================= */

async function getOwnedApp(id, user) {
  const app = (await query('SELECT * FROM applications WHERE id = ?', [id]))[0];
  if (!app || app.applicant_id !== user.id || app.type !== 'expense') return null;
  return app;
}

const EDITABLE = ['draft', 'rejected'];

/* ================= 路由 ================= */

// 创建报销申请草稿
router.post('/draft', async (req, res) => {
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const appNo = await nextNo('EXP', conn);
    const [r] = await conn.query(
      `INSERT INTO applications(type, app_no, applicant_id, department_id, title, amount, payee_name, status)
       VALUES('expense', ?, ?, ?, ?, 0, '', 'draft')`,
      [appNo, req.user.id, req.user.department_id, '报销申请（未上传清单）']
    );
    await conn.commit();
    await audit(req, 'create_expense_draft', 'application', r.insertId, { app_no: appNo });
    res.json({ id: r.insertId, app_no: appNo });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

// 上传并解析报销单 xlsx：覆盖明细、回填主题/部门/报销人/日期/总金额
router.post('/:id/parse', uploadXlsx.single('file'), async (req, res) => {
  const app = await getOwnedApp(req.params.id, req.user);
  if (!app) return res.status(404).json({ error: '报销申请不存在' });
  if (!EDITABLE.includes(app.status)) return res.status(400).json({ error: '当前状态不可重新上传清单' });

  let parsed;
  try {
    parsed = parseExpenseWorkbook(req.file.path);
  } catch (e) {
    fs.promises.unlink(req.file.path).catch(() => {});
    return res.status(400).json({ error: '报销单解析失败：' + e.message });
  }
  const rel = path.relative(config.uploadDir, req.file.path).replace(/\\/g, '/');

  const conn = await getConn();
  try {
    await conn.beginTransaction();
    // 旧明细的附件引用清理（发票台账保留，附件物理删除）
    const oldAtts = await conn.query("SELECT * FROM attachments WHERE application_id = ? AND kind = 'item'", [app.id]);
    await conn.query('DELETE FROM expense_items WHERE application_id = ?', [app.id]);
    await conn.query("DELETE FROM attachments WHERE application_id = ? AND kind = 'item'", [app.id]);
    for (const a of oldAtts[0]) fs.promises.unlink(path.join(config.uploadDir, a.file_path)).catch(() => {});
    // 源文件附件（每个申请保留最新一份）
    await conn.query("DELETE FROM attachments WHERE application_id = ? AND kind = 'source'", [app.id]);
    await conn.query(
      "INSERT INTO attachments(application_id, kind, file_path, original_name) VALUES(?, 'source', ?, ?)",
      [app.id, rel, req.file.originalname]
    );
    await conn.query(
      'UPDATE applications SET title=?, declared_department=?, declared_applicant=?, expense_date=?, amount=? WHERE id=?',
      [parsed.title, parsed.department, parsed.applicant, parsed.expense_date, parsed.total, app.id]
    );
    for (const it of parsed.items) {
      await conn.query(
        `INSERT INTO expense_items(application_id, seq, biz_date, reason, qty, unit, price, amount, invoiced_amount, uninvoiced_amount, remark)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        [app.id, it.seq, it.biz_date, it.reason, it.qty, it.unit, it.price, it.amount, it.invoiced_amount, it.uninvoiced_amount, it.remark]
      );
    }
    await conn.commit();
    await audit(req, 'parse_expense_xlsx', 'application', app.id,
      { file: req.file.originalname, items: parsed.items.length, total: parsed.total });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const items = await query('SELECT * FROM expense_items WHERE application_id = ? ORDER BY seq', [app.id]);
  const updated = (await query('SELECT * FROM applications WHERE id = ?', [app.id]))[0];
  res.json({ application: updated, items });
});

// 保存（覆盖）编辑后的明细，重算总金额
router.put('/:id/items', async (req, res) => {
  const app = await getOwnedApp(req.params.id, req.user);
  if (!app) return res.status(404).json({ error: '报销申请不存在' });
  if (!EDITABLE.includes(app.status)) return res.status(400).json({ error: '当前状态不可编辑明细' });
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (!items.length) return res.status(400).json({ error: '至少保留一行明细' });

  const conn = await getConn();
  try {
    await conn.beginTransaction();
    // 保留已有行的附件/发票关联：按 id 更新、删除不存在的、插入新增的
    const existing = (await conn.query('SELECT id FROM expense_items WHERE application_id = ?', [app.id]))[0];
    const keepIds = items.filter(i => i.id).map(i => i.id);
    const toDelete = existing.filter(e => !keepIds.includes(e.id));
    for (const d of toDelete) {
      const [inv] = await conn.query('SELECT invoice_id, attachment_id FROM expense_items WHERE id = ?', [d.id]);
      if (inv[0].invoice_id) await conn.query('DELETE FROM invoices WHERE id = ?', [inv[0].invoice_id]);
      if (inv[0].attachment_id) await conn.query('DELETE FROM attachments WHERE id = ?', [inv[0].attachment_id]);
      await conn.query('DELETE FROM expense_items WHERE id = ?', [d.id]);
    }
    let total = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const row = [
        it.seq != null ? parseInt(it.seq, 10) : i + 1,
        it.biz_date || null, String(it.reason || ''), it.qty ?? null, String(it.unit || ''),
        it.price ?? null, it.amount ?? null, it.invoiced_amount ?? null, it.uninvoiced_amount ?? null,
        String(it.remark || '')
      ];
      total += parseFloat(it.amount) || 0;
      if (it.id) {
        await conn.query(
          `UPDATE expense_items SET seq=?, biz_date=?, reason=?, qty=?, unit=?, price=?, amount=?, invoiced_amount=?, uninvoiced_amount=?, remark=? WHERE id=? AND application_id=?`,
          [...row, it.id, app.id]
        );
      } else {
        await conn.query(
          `INSERT INTO expense_items(application_id, seq, biz_date, reason, qty, unit, price, amount, invoiced_amount, uninvoiced_amount, remark)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [app.id, ...row]
        );
      }
    }
    total = Math.round(total * 100) / 100;
    await conn.query('UPDATE applications SET amount = ? WHERE id = ?', [total, app.id]);
    if (req.body?.sheet) {
      const sheet = JSON.stringify(normalizeExpenseSheet(req.body.sheet));
      await conn.query(
        `INSERT INTO application_expense_sheets(application_id, data) VALUES(?,?)
         ON DUPLICATE KEY UPDATE data=VALUES(data), updated_at=NOW()`,
        [app.id, sheet]
      );
    }
    await conn.commit();
    await audit(req, 'save_expense_items', 'application', app.id, { items: items.length, total });
    res.json({ items: await query('SELECT * FROM expense_items WHERE application_id = ? ORDER BY seq', [app.id]), total,
      sheet: req.body?.sheet ? normalizeExpenseSheet(req.body.sheet) : null });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

// 明细行上传附件：发票类自动 OCR + 查重并挂到发票台账；非发票仅作普通附件
// 同一申请内或不同申请间出现相同发票号码，均直接 409 拒绝并删除本次上传文件
router.post('/items/:itemId/file', uploadItemFile.single('file'), async (req, res) => {
  const item = (await query('SELECT * FROM expense_items WHERE id = ?', [req.params.itemId]))[0];
  if (!item) return res.status(404).json({ error: '明细行不存在' });
  const app = await getOwnedApp(item.application_id, req.user);
  if (!app) return res.status(403).json({ error: '无权操作' });
  if (!EDITABLE.includes(app.status)) return res.status(400).json({ error: '当前状态不可上传附件' });

  const rel = path.relative(config.uploadDir, req.file.path).replace(/\\/g, '/');
  const ext = path.extname(req.file.originalname).toLowerCase();
  const invoiceLike = ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.pdf', '.ofd'].includes(ext);

  // 先完成新文件的 OCR 和查重；若重复，保留该行旧附件不变
  let ocr = null;
  if (invoiceLike) {
    ocr = await recognizeInvoice(req.file.path, req.file.originalname);
    const invoiceNo = ocr.fields.invoice_no;
    if (invoiceNo) {
      const rows = await query(
        `SELECT i.id, i.application_id, a.app_no FROM invoices i
         JOIN applications a ON a.id = i.application_id
         WHERE i.invoice_no = ? AND a.status NOT IN ('rejected','cancelled') AND i.id <> ?`,
        [invoiceNo, item.invoice_id || 0]
      );
      if (rows.length) {
        const inCurrent = rows.some(r => r.application_id === app.id);
        const apps = [...new Set(rows.map(r => r.app_no))].join('、');
        await fs.promises.unlink(req.file.path).catch(() => {});
        await audit(req, 'reject_duplicate_item_invoice', 'expense_item', item.id,
          { invoice_no: invoiceNo, in_current_application: inCurrent, duplicated_in: apps });
        return res.status(409).json({
          error: `发票号码 ${invoiceNo} 已存在于${inCurrent ? '本申请的其他明细行' : `申请 ${apps}`}，本次上传未保存。请更换新的发票。`
        });
      }
    }
  }

  // 新文件确认可保存后，再清理旧附件，避免重复上传失败导致原附件丢失
  if (item.invoice_id) {
    const old = (await query('SELECT file_path FROM invoices WHERE id = ?', [item.invoice_id]))[0];
    await query('DELETE FROM invoices WHERE id = ?', [item.invoice_id]);
    if (old) await fs.promises.unlink(path.join(config.uploadDir, old.file_path)).catch(() => {});
  }
  if (item.attachment_id) {
    const old = (await query('SELECT file_path FROM attachments WHERE id = ?', [item.attachment_id]))[0];
    await query('DELETE FROM attachments WHERE id = ?', [item.attachment_id]);
    if (old) await fs.promises.unlink(path.join(config.uploadDir, old.file_path)).catch(() => {});
  }

  if (ocr?.fields.invoice_no) {
    const f = ocr.fields;
    const r = await query(
      `INSERT INTO invoices(application_id, invoice_no, invoice_date, seller, buyer, amount, tax_amount, file_path, original_name, file_type, ocr_status, ocr_raw, dup_flag, added_after_submit)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,0)`,
      [app.id, f.invoice_no, f.invoice_date || null, f.seller || '', f.buyer || '', toMoney(f.amount), toMoney(f.tax_amount),
       rel, req.file.originalname, ext.slice(1), ocr.status, ocr.raw || '']
    );
    await query('UPDATE expense_items SET invoice_id = ?, attachment_id = NULL WHERE id = ?', [r.insertId, item.id]);
    await audit(req, 'upload_item_invoice', 'expense_item', item.id, { invoice_no: f.invoice_no, dup: false });
    return res.json({
      item: (await query('SELECT * FROM expense_items WHERE id = ?', [item.id]))[0],
      invoice: (await query('SELECT * FROM invoices WHERE id = ?', [r.insertId]))[0],
      is_invoice: true,
      warning: null
    });
  }

  // 非发票：普通附件
  const r = await query(
    "INSERT INTO attachments(application_id, item_id, kind, file_path, original_name) VALUES(?, ?, 'item', ?, ?)",
    [app.id, item.id, rel, req.file.originalname]
  );
  await query('UPDATE expense_items SET attachment_id = ?, invoice_id = NULL WHERE id = ?', [r.insertId, item.id]);
  await audit(req, 'upload_item_file', 'expense_item', item.id, { file: req.file.originalname });
  res.json({
    item: (await query('SELECT * FROM expense_items WHERE id = ?', [item.id]))[0],
    attachment: (await query('SELECT * FROM attachments WHERE id = ?', [r.insertId]))[0],
    is_invoice: false
  });
});

module.exports = router;
