const express = require('express');
const { query, getConn, nextNo } = require('../db');
const { authRequired } = require('../middleware/auth');
const { audit, auditTx } = require('../middleware/audit');
const engine = require('../services/approvalEngine');
const { normalizePaymentSheet, paymentTitle, applicationToPaymentSheet } = require('../utils/formSheet');

const router = express.Router();
router.use(authRequired);

const LIST_SQL = `
  SELECT a.*, u.name AS applicant_name, d.name AS department_name,
    (SELECT COUNT(*) FROM invoices i WHERE i.application_id = a.id AND i.append_status NOT IN ('pending','staged')) AS invoice_count,
    (SELECT COUNT(*) FROM invoices i WHERE i.application_id = a.id AND i.dup_flag = 1 AND i.append_status NOT IN ('pending','staged')) AS dup_count
  FROM applications a
  LEFT JOIN users u ON u.id = a.applicant_id
  LEFT JOIN departments d ON d.id = a.department_id`;

function parseSheetData(row) {
  if (!row?.data) return null;
  return typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
}

async function loadSheet(appId) {
  const row = (await query('SELECT data, updated_at FROM application_expense_sheets WHERE application_id = ?', [appId]))[0];
  return row ? { data: parseSheetData(row), updated_at: row.updated_at } : null;
}

async function attachExpenseFiles(items) {
  for (const item of items) {
    item.invoice_files = await query('SELECT * FROM invoices WHERE item_id=? OR id=? ORDER BY id', [item.id, item.invoice_id || 0]);
    item.voucher_files = await query(`SELECT * FROM attachments
      WHERE (item_id=? OR id=?) AND kind IN ('voucher','item') ORDER BY id`, [item.id, item.attachment_id || 0]);
  }
  return items;
}

// 我的申请列表
router.get('/mine', async (req, res) => {
  const { status } = req.query;
  let sql = LIST_SQL + ' WHERE a.applicant_id = ?';
  const params = [req.user.id];
  if (status) { sql += ' AND a.status = ?'; params.push(status); }
  sql += ' ORDER BY a.id DESC LIMIT 500';
  res.json({ list: await query(sql, params) });
});

// 详情（申请人本人、审批链上人员、财务、管理员可见）
router.get('/:id', async (req, res) => {
  let app = (await query(LIST_SQL + ' WHERE a.id = ?', [req.params.id]))[0];
  if (!app) return res.status(404).json({ error: '申请不存在' });
  const loadSteps = () => query(
    `SELECT s.*, u.name AS approver_name, ou.name AS original_approver_name, au.name AS acted_by_name
     FROM approval_steps s
     LEFT JOIN users u ON u.id = s.approver_id
     LEFT JOIN users ou ON ou.id = s.original_approver_id
     LEFT JOIN users au ON au.id = s.acted_by
     WHERE s.application_id = ? ORDER BY s.step_order`, [app.id]);
  let steps = await loadSteps();
  const assigned = steps.some(s => engine.sameId(s.approver_id, req.user.id)
    || engine.sameId(s.acted_by, req.user.id) || engine.sameId(s.original_approver_id, req.user.id));
  const hqFinance = (app.finance_scope || 'hq') === 'hq'
    && req.user.roles.some(r => ['cashier', 'finance'].includes(r));
  const branchFinance = engine.branchFinanceCanAccess(app, steps, req.user);
  const isParty = engine.sameId(app.applicant_id, req.user.id)
    || req.user.roles.includes('admin') || assigned || hqFinance || branchFinance;
  if (!isParty) return res.status(403).json({ error: '无权查看该申请' });

  // 运行时自愈：旧版本或异常写入产生的 null/本人 pending，在查看详情时立即跳过并推进。
  const repair = await engine.repairApplicationSteps(app);
  if (repair.changed) {
    app = (await query(LIST_SQL + ' WHERE a.id = ?', [req.params.id]))[0];
    steps = await loadSteps();
  }

  // 待财务复核的追加发票不进入正式发票台账，单独返回 supplements
  const invoices = await query("SELECT * FROM invoices WHERE application_id = ? AND append_status NOT IN ('pending','staged') ORDER BY id", [app.id]);
  const supplements = await query("SELECT * FROM invoices WHERE application_id = ? AND append_status = 'pending' ORDER BY append_requested_at DESC", [app.id]);
  const stagedInvoices = engine.sameId(app.applicant_id, req.user.id)
    ? await query("SELECT * FROM invoices WHERE application_id=? AND append_status='staged' ORDER BY id", [app.id])
    : [];
  // OCR 识别出的发票金额合计：未识别出金额的发票按 0 计入，不阻塞详情页
  const invoiceSummary = (await query(
    'SELECT COALESCE(SUM(COALESCE(amount, 0)), 0) AS total FROM invoices WHERE application_id = ? AND append_status NOT IN (\'pending\',\'staged\')',
    [app.id]
  ))[0];
  app.invoice_amount_total = Number(Number(invoiceSummary.total || 0).toFixed(2));
  const payment = (await query(
    `SELECT p.*, u.name AS operator_name FROM payments p LEFT JOIN users u ON u.id = p.operator_id
     WHERE p.application_id = ?`, [app.id]))[0] || null;
  // 报销申请带明细；付款申请带付款申请书。附件对两类申请均返回（付款申请含“其他附件”）。
  let items = [];
  const attachments = await query('SELECT * FROM attachments WHERE application_id = ? ORDER BY id', [app.id]);
  let sheet = null;
  if (app.type === 'expense') {
    items = await query(
      `SELECT e.*, i.invoice_no, i.dup_flag AS invoice_dup, a.original_name AS attachment_name
       FROM expense_items e
       LEFT JOIN invoices i ON i.id = e.invoice_id
       LEFT JOIN attachments a ON a.id = e.attachment_id
       WHERE e.application_id = ? ORDER BY e.seq`, [app.id]);
    await attachExpenseFiles(items);
    sheet = await loadSheet(app.id);
    // 报销单统一以数组返回（支持多张）；历史单对象转为单元素数组，旧数据保持不变
    if (sheet) sheet.data = Array.isArray(sheet.data) ? sheet.data : (sheet.data ? [sheet.data] : []);
  } else {
    // 升级前的历史付款申请没有随单 JSON，用原有核心字段即时映射，保证详情和打包仍可用。
    sheet = await loadSheet(app.id);
    if (!sheet) sheet = { data: applicationToPaymentSheet(app), updated_at: null, synthetic: true };
  }
  res.json({ application: app, steps, invoices, payment, items, attachments, supplements, stagedInvoices, sheet });
});

// 删除草稿或已撤回申请（仅申请人本人；级联清理发票/明细/附件及磁盘文件）
router.delete('/:id', async (req, res) => {
  const fs = require('fs');
  const path = require('path');
  const config = require('../config');
  const app = (await query('SELECT * FROM applications WHERE id = ?', [req.params.id]))[0];
  if (!app || app.applicant_id !== req.user.id) return res.status(404).json({ error: '申请不存在' });
  if (!['draft', 'cancelled'].includes(app.status)) {
    return res.status(400).json({ error: '仅草稿或已撤回状态的申请可删除' });
  }

  const files = [
    ...(await query('SELECT file_path FROM invoices WHERE application_id = ?', [app.id])),
    ...(await query('SELECT file_path FROM attachments WHERE application_id = ?', [app.id]))
  ];
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const [locked] = await conn.query('SELECT status FROM applications WHERE id=? FOR UPDATE', [app.id]);
    if (!locked.length || !['draft', 'cancelled'].includes(locked[0].status)) {
      await conn.rollback();
      return res.status(409).json({ error: '申请状态已变化，当前不可删除' });
    }
    await conn.query('DELETE FROM invoices WHERE application_id = ?', [app.id]);
    await conn.query('DELETE FROM expense_items WHERE application_id = ?', [app.id]);
    await conn.query('DELETE FROM attachments WHERE application_id = ?', [app.id]);
    await conn.query('DELETE FROM application_expense_sheets WHERE application_id = ?', [app.id]);
    await conn.query('DELETE FROM approval_steps WHERE application_id = ?', [app.id]);
    await conn.query('DELETE FROM applications WHERE id = ?', [app.id]);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  for (const f of files) {
    fs.promises.unlink(path.join(config.uploadDir, f.file_path)).catch(() => {});
  }
  await audit(req, app.status === 'cancelled' ? 'delete_cancelled' : 'delete_draft', 'application', app.id,
    { app_no: app.app_no, title: app.title, previous_status: app.status });
  res.json({ ok: true });
});

// 新建付款申请草稿（付款申请书随申请保存；标题按收款单位自动生成）
router.post('/', async (req, res) => {
  const b = req.body || {};
  const sheet = normalizePaymentSheet(b.sheet || b);
  const amount = parseFloat(sheet.amount);
  if (!(amount > 0) || amount > 9999999.99 || !sheet.payeeName) {
    return res.status(400).json({ error: '付款申请书的收款单位和合计金额为必填项，合计金额不能超过 9,999,999.99 元' });
  }
  const title = paymentTitle(sheet);
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const appNo = await nextNo('PAY', conn);
    const [r] = await conn.query(
      `INSERT INTO applications(app_no, applicant_id, department_id, title, amount, reason, payee_name, payee_bank, payee_account, status, is_hr)
       VALUES(?,?,?,?,?,?,?,?,?,'draft',?)`,
      [appNo, req.user.id, req.user.department_id, title, amount, sheet.reason, sheet.payeeName, sheet.bank, sheet.account, b.is_hr ? 1 : 0]
    );
    await conn.query(
      `INSERT INTO application_expense_sheets(application_id, data) VALUES(?,?)
       ON DUPLICATE KEY UPDATE data=VALUES(data), updated_at=NOW()`,
      [r.insertId, JSON.stringify(sheet)]
    );
    await conn.commit();
    await audit(req, 'create_draft', 'application', r.insertId, { app_no: appNo, title, amount });
    res.json({ id: r.insertId, app_no: appNo, sheet });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

// 编辑付款申请草稿/驳回单
router.put('/:id', async (req, res) => {
  const app = (await query('SELECT * FROM applications WHERE id = ?', [req.params.id]))[0];
  if (!app || app.applicant_id !== req.user.id || app.type !== 'payment') return res.status(404).json({ error: '申请不存在' });
  if (!['draft', 'rejected', 'cancelled'].includes(app.status)) return res.status(400).json({ error: '当前状态不可编辑' });
  const sheet = normalizePaymentSheet(req.body?.sheet || req.body || {});
  const amount = parseFloat(sheet.amount);
  if (!(amount > 0) || amount > 9999999.99 || !sheet.payeeName) {
    return res.status(400).json({ error: '付款申请书的收款单位和合计金额为必填项，合计金额不能超过 9,999,999.99 元' });
  }
  const title = paymentTitle(sheet);
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    await conn.query(
      'UPDATE applications SET title=?, amount=?, reason=?, payee_name=?, payee_bank=?, payee_account=?, is_hr=? WHERE id=?',
      [title, amount, sheet.reason, sheet.payeeName, sheet.bank, sheet.account, req.body?.is_hr ? 1 : 0, app.id]
    );
    await conn.query(
      `INSERT INTO application_expense_sheets(application_id, data) VALUES(?,?)
       ON DUPLICATE KEY UPDATE data=VALUES(data), updated_at=NOW()`,
      [app.id, JSON.stringify(sheet)]
    );
    await conn.commit();
    await audit(req, 'update_draft', 'application', app.id, { title, amount });
    res.json({ ok: true, sheet });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

// 提交申请：匹配流程 -> 生成审批步骤（本人节点保留待办）-> 发票查重拦截
router.post('/:id/submit', async (req, res) => {
  const app = (await query('SELECT * FROM applications WHERE id = ?', [req.params.id]))[0];
  if (!app || app.applicant_id !== req.user.id) return res.status(404).json({ error: '申请不存在' });
  if (!['draft', 'rejected', 'cancelled'].includes(app.status)) return res.status(400).json({ error: '当前状态不可提交' });

  // 报销申请：每行明细必须至少有 1 个发票/凭证附件（发票 OCR 查重，收据等仅作附件）
  if (app.type === 'expense') {
    const fileRows = await query(`SELECT e.id, e.seq, e.invoiced_amount, e.uninvoiced_amount,
      (SELECT COUNT(*) FROM invoices i WHERE i.item_id=e.id OR i.id=e.invoice_id) AS invoice_count,
      (SELECT COUNT(*) FROM attachments x WHERE (x.item_id=e.id OR x.id=e.attachment_id)
        AND x.kind IN ('voucher','item')) AS voucher_count
      FROM expense_items e WHERE e.application_id=? ORDER BY e.seq`, [app.id]);
    const missingInvoice = fileRows.filter(r => Number(r.invoiced_amount) > 0 && !Number(r.invoice_count));
    const missingVoucher = fileRows.filter(r => Number(r.uninvoiced_amount) > 0 && !Number(r.voucher_count));
    const missingAny = fileRows.filter(r => !(Number(r.invoiced_amount) > 0) && !(Number(r.uninvoiced_amount) > 0)
      && !Number(r.invoice_count) && !Number(r.voucher_count));
    if (missingInvoice.length) return res.status(400).json({
      error: `第 ${missingInvoice.map(r => r.seq).join('、')} 行填写了有发票金额，必须上传 PDF 发票` });
    if (missingVoucher.length) return res.status(400).json({
      error: `第 ${missingVoucher.map(r => r.seq).join('、')} 行填写了无发票金额，必须上传凭证` });
    if (missingAny.length) return res.status(400).json({
      error: `第 ${missingAny.map(r => r.seq).join('、')} 行未上传发票或凭证` });
    // 费用报销单：仅当存在“有发票金额”时才要求随单填写；此时每张都必须填完整
    const hasInvoiced = fileRows.some(r => Number(r.invoiced_amount) > 0);
    if (hasInvoiced) {
      const sheetRow = (await query('SELECT data FROM application_expense_sheets WHERE application_id = ?', [app.id]))[0];
      const raw = sheetRow ? (typeof sheetRow.data === 'string' ? JSON.parse(sheetRow.data) : sheetRow.data) : null;
      const sheets = raw == null ? [] : (Array.isArray(raw) ? raw : [raw]);
      if (!sheets.length) {
        return res.status(400).json({ error: '存在有发票金额，请填写随单费用报销单：报销部门及至少一行用途和有效金额为必填' });
      }
      for (let i = 0; i < sheets.length; i++) {
        const s = sheets[i] || {};
        const hasRow = (s.rows || []).some(r => String(r.purpose || '').trim() && Number(r.amount) > 0);
        if (!String(s.dept || '').trim() || !hasRow) {
          return res.status(400).json({ error: `第 ${i + 1} 张费用报销单未填完整：报销部门及至少一行用途和有效金额为必填` });
        }
        if (!String(s.sig?.applicant || '').trim() || !String(s.sig?.receiver || '').trim()) {
          return res.status(400).json({ error: `第 ${i + 1} 张费用报销单的“报销人”和“领款人”均为必填项` });
        }
      }
    }
  }

  // 付款申请：提交前以服务端规范化付款申请书为准，日期固定为提交当天，并同步回核心字段。
  if (app.type === 'payment') {
    const existing = parseSheetData((await query('SELECT data FROM application_expense_sheets WHERE application_id = ?', [app.id]))[0]);
    const sheet = normalizePaymentSheet(existing || applicationToPaymentSheet(app));
    const amount = parseFloat(sheet.amount);
    if (!(amount > 0) || amount > 9999999.99 || !sheet.payeeName) {
      return res.status(400).json({ error: '付款申请书的收款单位和合计金额为必填项，合计金额不能超过 9,999,999.99 元' });
    }
    if (!String(sheet.sig?.maker || '').trim()) {
      return res.status(400).json({ error: '付款申请书的“制单”为必填项，请填写后再提交审批' });
    }
    app.title = paymentTitle(sheet);
    app.amount = amount;
    app.reason = sheet.reason;
    app.payee_name = sheet.payeeName;
    app.payee_bank = sheet.bank;
    app.payee_account = sheet.account;
    await query(
      'UPDATE applications SET title=?, amount=?, reason=?, payee_name=?, payee_bank=?, payee_account=? WHERE id=?',
      [app.title, amount, sheet.reason, sheet.payeeName, sheet.bank, sheet.account, app.id]
    );
    await query(
      `INSERT INTO application_expense_sheets(application_id, data) VALUES(?,?)
       ON DUPLICATE KEY UPDATE data=VALUES(data), updated_at=NOW()`,
      [app.id, JSON.stringify(sheet)]
    );
  }

  // 空发票号码不得提交：否则查重条件 invoice_no <> '' 会直接跳过，等于获得一张无法查重的发票。
  // 上传不阻断（OCR 可能识别失败），但提交前必须补录号码。
  const blankNos = await query(
    "SELECT id FROM invoices WHERE application_id = ? AND invoice_no = '' AND append_status NOT IN ('pending','staged')",
    [app.id]
  );
  if (blankNos.length) {
    return res.status(400).json({
      error: `有 ${blankNos.length} 张发票未填写发票号码，无法查重。请在发票列表中补录发票号码后再提交；收据等非发票凭证请作为普通附件上传`
    });
  }

  // 本申请内部发票号码查重（兜底：即使绕过上传接口，也不能提交同号发票）
  const internalDups = await query(
    `SELECT invoice_no, COUNT(*) c FROM invoices
     WHERE application_id = ? AND invoice_no <> '' AND append_status NOT IN ('pending','staged')
     GROUP BY invoice_no HAVING COUNT(*) > 1`, [app.id]
  );
  if (internalDups.length) {
    return res.status(409).json({
      error: `本申请内部存在重复发票号码：${internalDups.map(d => d.invoice_no).join('、')}，请更换重复明细行的发票后再提交`
    });
  }

  // 发票重复报销拦截
  const dups = await query(
    `SELECT i.invoice_no, o.app_no AS other_app_no FROM invoices i
     JOIN applications o ON o.id = i.application_id
     WHERE i.invoice_no <> '' AND i.append_status<>'staged' AND o.status NOT IN ('rejected','cancelled') AND i.application_id <> ?
       AND i.invoice_no IN (SELECT invoice_no FROM invoices WHERE application_id = ? AND invoice_no <> '' AND append_status<>'staged')`,
    [app.id, app.id]
  );
  if (dups.length) {
    return res.status(409).json({
      error: `发票号码重复，涉嫌重复报销：${dups.map(d => `${d.invoice_no}（已用于 ${d.other_app_no}）`).join('、')}`
    });
  }

  // 匹配审批流程：申请人当前所属部门优先，其次按金额区间；无部门专属匹配时才用通用流程。
  const departmentId = req.user.department_id ?? app.department_id ?? null;
  const flow = await engine.findMatchingFlow(departmentId, app.amount, app.is_hr);
  if (!flow) {
    return res.status(400).json({
      error: app.is_hr
        ? '当前人力费用申请没有匹配的审批流程，请管理员检查人力费用流程的适用部门与金额区间'
        : '当前普通申请没有匹配该金额的审批流程，请管理员检查普通流程的适用部门与金额区间'
    });
  }

  const conn = await getConn();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM approval_steps WHERE application_id = ?', [app.id]);
    const steps = engine.normalizeSteps(
      await engine.buildSteps(app.id, req.user, flow), app.applicant_id
    );
    for (const s of steps) {
      await conn.query(
        `INSERT INTO approval_steps(application_id, step_order, node_type, step_name, approver_id, original_approver_id, role_required, status, comment)
         VALUES(?,?,?,?,?,?,?,?,?)`,
        [app.id, s.step_order, s.node_type || 'approval', s.step_name, s.approver_id, s.original_approver_id, s.role_required,
         s.status || 'pending', s.comment || '']
      );
    }
    const firstPending = engine.nextPendingStep(steps, app.applicant_id);
    const financeScope = await engine.detectFinanceScope(steps);
    // 占用发票号码：数据库唯一索引兜底并发重复报销；重复占用会触发 ER_DUP_ENTRY
    await conn.query(
      "UPDATE invoices SET dedup_key = NULLIF(invoice_no, '') WHERE application_id = ? AND append_status NOT IN ('pending','staged')",
      [app.id]
    );
    const [submitted] = await conn.query(
      "UPDATE applications SET department_id=?, status=?, flow_id=?, current_step=?, finance_scope=?, branch_owner_id=NULL, submitted_at=NOW(), finished_at=NULL WHERE id=? AND status IN ('draft','rejected','cancelled')",
      [departmentId, firstPending ? engine.statusForNode(firstPending.node_type) : 'approved', flow.id,
       firstPending ? firstPending.step_order : 0, financeScope, app.id]
    );
    if (submitted.affectedRows !== 1) {
      await conn.rollback();
      return res.status(409).json({ error: '该申请已被提交或状态已变化，请刷新后再操作' });
    }
    await auditTx(conn, req, 'submit', 'application', app.id, { app_no: app.app_no, flow: flow.name, is_hr: !!app.is_hr, finance_scope: financeScope });
    await conn.commit();
    res.json({ ok: true, flow: flow.name, steps });
  } catch (e) {
    await conn.rollback();
    if (e.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: '发票号码已被其他申请占用，涉嫌重复报销，请核对后再提交' });
    }
    return res.status(400).json({ error: e.message });
  } finally {
    conn.release();
  }
});

// 撤回（仅审批中且尚未有任何审批动作）
router.post('/:id/cancel', async (req, res) => {
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.id]);
    const app = rows[0];
    if (!app || app.applicant_id !== req.user.id) {
      await conn.rollback();
      return res.status(404).json({ error: '申请不存在' });
    }
    if (app.status !== 'approving') {
      await conn.rollback();
      return res.status(409).json({ error: '仅审批中的申请可撤回，当前状态可能已被审批人处理' });
    }
    const [acted] = await conn.query(
      "SELECT COUNT(*) c FROM approval_steps WHERE application_id = ? AND status <> 'pending'", [app.id]);
    if (acted[0].c > 0) {
      await conn.rollback();
      return res.status(400).json({ error: '已有审批动作，不可撤回' });
    }
    const [r] = await conn.query(
      "UPDATE applications SET status='cancelled', finished_at=NOW() WHERE id=? AND status='approving'", [app.id]);
    if (r.affectedRows !== 1) {
      await conn.rollback();
      return res.status(409).json({ error: '该申请状态已变化，请刷新后再操作' });
    }
    // 撤回释放发票号码占用
    await conn.query('UPDATE invoices SET dedup_key = NULL WHERE application_id = ?', [app.id]);
    await auditTx(conn, req, 'cancel', 'application', app.id, { app_no: app.app_no });
    await conn.commit();
    res.json({ ok: true });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

module.exports = router;
