const express = require('express');
const { query, getConn } = require('../db');
const { authRequired, requireBusinessRole } = require('../middleware/auth');
const { auditTx } = require('../middleware/audit');

const router = express.Router();
router.use(authRequired, requireBusinessRole('finance', 'cashier'));

const BASE_SQL = `
  SELECT a.*, u.name AS applicant_name, d.name AS department_name,
    (SELECT COUNT(*) FROM invoices i WHERE i.application_id = a.id AND i.append_status <> 'pending') AS invoice_count
  FROM applications a
  JOIN users u ON u.id = a.applicant_id
  LEFT JOIN departments d ON d.id = a.department_id`;

// 出纳待办：待出纳审核 + 待付款；财务待办：已付款待归档。管理员显示全部。
router.get('/counts', async (req, res) => {
  const rows = await query(
    "SELECT status, COUNT(*) c FROM applications WHERE status IN ('finance_review','approved','paid') GROUP BY status"
  );
  const counts = { finance_review: 0, approved: 0, paid: 0,
    ...Object.fromEntries(rows.map(r => [r.status, Number(r.c)])) };
  const isCashier = req.user.roles.includes('cashier') || req.user.roles.includes('admin');
  const isFinance = req.user.roles.includes('finance') || req.user.roles.includes('admin');
  counts.total = (isCashier ? counts.finance_review + counts.approved : 0) + (isFinance ? counts.paid : 0);
  res.json(counts);
});

router.get('/queue', async (req, res) => {
  const status = ['finance_review', 'approved', 'paid', 'archived'].includes(req.query.status)
    ? req.query.status : 'finance_review';
  if (status !== 'archived') {
    const list = await query(BASE_SQL + ' WHERE a.status = ? ORDER BY a.id DESC LIMIT 300', [status]);
    return res.json({ list, total: list.length, page: 1, pageSize: list.length || 20 });
  }

  const pageSize = [20, 50, 100].includes(Number(req.query.pageSize)) ? Number(req.query.pageSize) : 20;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const conditions = ["a.status = 'archived'"];
  const params = [];
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (dateRe.test(String(req.query.dateFrom || ''))) {
    conditions.push('a.submitted_at >= ?');
    params.push(`${req.query.dateFrom} 00:00:00`);
  }
  if (dateRe.test(String(req.query.dateTo || ''))) {
    conditions.push('a.submitted_at <= ?');
    params.push(`${req.query.dateTo} 23:59:59`);
  }
  const title = String(req.query.title || '').trim();
  if (title) {
    conditions.push('a.title LIKE ?');
    params.push(`%${title}%`);
  }
  const applicant = String(req.query.applicant || '').trim();
  if (applicant) {
    conditions.push('(u.username LIKE ? OR u.name LIKE ?)');
    params.push(`%${applicant}%`, `%${applicant}%`);
  }
  const where = ' WHERE ' + conditions.join(' AND ');
  const total = Number((await query(
    `SELECT COUNT(*) AS c FROM applications a JOIN users u ON u.id = a.applicant_id${where}`, params
  ))[0].c || 0);
  const list = await query(
    `${BASE_SQL}${where} ORDER BY a.submitted_at DESC, a.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  res.json({ list, total, page, pageSize });
});

// 出纳审核：付款申请与报销申请统一进入 approved（待付款）；驳回必须填原因。
router.post('/:id/review', requireBusinessRole('cashier'), async (req, res) => {
  const { action, comment } = req.body || {};
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: '非法操作' });
  if (action === 'reject' && !(comment || '').trim()) return res.status(400).json({ error: '驳回必须填写原因' });
  const nextStatus = action === 'approve' ? 'approved' : 'rejected';
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.id]);
    const app = rows[0];
    if (!app || app.status !== 'finance_review') {
      await conn.rollback();
      return res.status(409).json({ error: '该申请不在待出纳审核环节，可能已被其他人处理，请刷新' });
    }
    const [r] = await conn.query(
      "UPDATE applications SET status=?, finance_comment=?, finished_at=IF(?='rejected', NOW(), finished_at) WHERE id=? AND status='finance_review'",
      [nextStatus, (comment || '').trim(), nextStatus, app.id]
    );
    if (r.affectedRows !== 1) {
      await conn.rollback();
      return res.status(409).json({ error: '该申请状态已变更，请刷新后再操作' });
    }
    if (nextStatus === 'rejected') {
      await conn.query('UPDATE invoices SET dedup_key = NULL WHERE application_id = ?', [app.id]);
    }
    await auditTx(conn, req, action === 'approve' ? 'cashier_approve' : 'cashier_reject', 'application', app.id,
      { app_no: app.app_no, type: app.type, next: nextStatus, comment: (comment || '').trim() });
    await conn.commit();
    res.json({ ok: true, status: nextStatus });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

function normalizePaidAt(v) {
  if (!v) return new Date();
  const s = String(v).replace('T', ' ');
  return s.length === 16 ? `${s}:00` : s;
}

// 同一数据库事务完成单笔/合并付款：所有申请共用 payment_transactions 中的一条唯一流水号。
async function payApplications(req, res, applicationIds) {
  const ids = [...new Set((applicationIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length || ids.length > 100) return res.status(400).json({ error: '请选择 1～100 张待付款申请单' });
  const transactionNo = String(req.body?.transaction_no || '').trim();
  if (!transactionNo) return res.status(400).json({ error: '交易流水号为必填项' });
  if (transactionNo.length > 100) return res.status(400).json({ error: '交易流水号不能超过 100 个字符' });
  const method = String(req.body?.method || '银行转账').trim();
  const remark = String(req.body?.remark || '').trim();
  const paidAt = normalizePaidAt(req.body?.paid_at);

  const conn = await getConn();
  let apps = [];
  try {
    await conn.beginTransaction();
    // 锁定申请行，防止两个并发请求同时付款同一单据
    const [rows] = await conn.query(
      `SELECT * FROM applications WHERE id IN (?) AND status = 'approved' FOR UPDATE`, [ids]
    );
    apps = rows;
    if (apps.length !== ids.length) {
      await conn.rollback();
      return res.status(400).json({ error: '所选申请中包含非待付款状态的单据，请刷新列表后重新选择' });
    }
    const [existingPayments] = await conn.query('SELECT application_id FROM payments WHERE application_id IN (?)', [ids]);
    if (existingPayments.length) {
      await conn.rollback();
      return res.status(409).json({ error: '所选申请中已有付款记录，不能重复付款' });
    }
    const [dup] = await conn.query('SELECT id FROM payment_transactions WHERE transaction_no = ? FOR UPDATE', [transactionNo]);
    if (dup.length) {
      await conn.rollback();
      return res.status(409).json({ error: `交易流水号 ${transactionNo} 已使用，请核对后填写新的流水号` });
    }

    const total = Math.round(apps.reduce((sum, a) => sum + Number(a.amount || 0), 0) * 100) / 100;
    if (!(total > 0)) {
      await conn.rollback();
      return res.status(400).json({ error: '付款合计必须大于 0' });
    }
    const [tr] = await conn.query(
      `INSERT INTO payment_transactions(transaction_no, total_amount, application_count, method, paid_at, operator_id, remark)
       VALUES(?,?,?,?,?,?,?)`,
      [transactionNo, total, apps.length, method, paidAt, req.user.id, remark]
    );
    for (const app of apps) {
      await conn.query(
        `INSERT INTO payments(application_id, amount, method, transaction_no, transaction_id, paid_at, operator_id, remark)
         VALUES(?,?,?,?,?,?,?,?)`,
        [app.id, app.amount, method, transactionNo, tr.insertId, paidAt, req.user.id, remark]
      );
      await conn.query("UPDATE applications SET status='paid' WHERE id=?", [app.id]);
    }
    await auditTx(conn, req, apps.length > 1 ? 'batch_pay' : 'pay', 'payment_transaction', tr.insertId,
      { transaction_no: transactionNo, application_ids: ids, app_nos: apps.map(a => a.app_no), total });
    await conn.commit();
    res.json({ ok: true, transaction_id: tr.insertId, transaction_no: transactionNo, count: apps.length, total });
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: `交易流水号 ${transactionNo} 已使用，请核对后填写新的流水号` });
    }
    throw e;
  } finally {
    conn.release();
  }
}

router.post('/batch-pay', requireBusinessRole('cashier'), async (req, res) => {
  await payApplications(req, res, req.body?.application_ids);
});

router.post('/:id/pay', requireBusinessRole('cashier'), async (req, res) => {
  await payApplications(req, res, [Number(req.params.id)]);
});

// 归档仅财务负责（管理员按系统规则可代办）。发票打印登记功能已按要求删除。

router.post('/:id/archive', requireBusinessRole('finance'), async (req, res) => {
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.id]);
    const app = rows[0];
    if (!app || app.status !== 'paid') {
      await conn.rollback();
      return res.status(409).json({ error: '仅已付款的申请可归档，请刷新列表' });
    }
    // 有待财务复核的追加发票时禁止归档，避免归档后台账仍发生变化
    const [pending] = await conn.query(
      "SELECT COUNT(*) c FROM invoices WHERE application_id = ? AND append_status = 'pending'", [app.id]);
    if (Number(pending[0].c) > 0) {
      await conn.rollback();
      return res.status(409).json({ error: '该申请存在待复核的追加发票，请先处理追加发票复核再归档' });
    }
    const [r] = await conn.query(
      "UPDATE applications SET status='archived', finished_at=NOW() WHERE id=? AND status='paid'", [app.id]);
    if (r.affectedRows !== 1) {
      await conn.rollback();
      return res.status(409).json({ error: '该申请状态已变更，请刷新后再操作' });
    }
    await auditTx(conn, req, 'archive', 'application', app.id, { app_no: app.app_no });
    await conn.commit();
    res.json({ ok: true });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

router.get('/payments', async (req, res) => {
  const list = await query(
    `SELECT p.*, a.app_no, a.title, a.payee_name, u.name AS applicant_name, o.name AS operator_name
     FROM payments p
     JOIN applications a ON a.id = p.application_id
     JOIN users u ON u.id = a.applicant_id
     LEFT JOIN users o ON o.id = p.operator_id
     ORDER BY p.id DESC LIMIT 300`
  );
  res.json({ list });
});

module.exports = router;
