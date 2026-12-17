const express = require('express');
const { query, getConn } = require('../db');
const { authRequired, requireBusinessRole } = require('../middleware/auth');
const { auditTx } = require('../middleware/audit');
const engine = require('../services/approvalEngine');

const router = express.Router();
router.use(authRequired, requireBusinessRole('finance', 'cashier', 'branch_finance'));

const BASE_SQL = `
  SELECT a.*, u.name AS applicant_name, d.name AS department_name,
    (SELECT COUNT(*) FROM invoices i WHERE i.application_id = a.id AND i.append_status NOT IN ('pending','staged')) AS invoice_count
  FROM applications a
  JOIN users u ON u.id = a.applicant_id
  LEFT JOIN departments d ON d.id = a.department_id`;
const NODE_BY_STATUS = { finance_review: 'cashier_review', approved: 'payment', paid: 'archive' };

function isBranch(req) {
  return String(req.query.workspace || req.body?.workspace || '') === 'branch';
}
function roles(req) { return req.user.roles.length ? req.user.roles : ['']; }

function scopeCondition(req, ownedOnly = false) {
  if (isBranch(req)) {
    if (!req.user.roles.includes('branch_finance')) return { sql: '1=0', params: [] };
    if (ownedOnly) {
      return { sql: "a.finance_scope='branch' AND a.branch_owner_id=?", params: [req.user.id] };
    }
    // 角色级未认领单据仅本部门（所属分公司）可见；跨部门必须由节点明确指定人员。
    const departmentRule = req.user.department_id
      ? " OR (bf.approver_id IS NULL AND bf.role_required='branch_finance' AND a.department_id=?)" : '';
    const params = [req.user.id, req.user.id, req.user.id];
    if (req.user.department_id) params.push(req.user.department_id);
    return {
      sql: `a.finance_scope='branch' AND (a.branch_owner_id=? OR (a.branch_owner_id IS NULL AND EXISTS (
        SELECT 1 FROM approval_steps bf WHERE bf.application_id=a.id AND bf.node_type<>'approval'
          AND (bf.approver_id=? OR bf.acted_by=?${departmentRule})
      )))`,
      params
    };
  }
  if (!req.user.roles.some(r => ['cashier', 'finance'].includes(r))) return { sql: '1=0', params: [] };
  return { sql: "(a.finance_scope='hq' OR a.finance_scope IS NULL)", params: [] };
}

function activeCondition(req, status) {
  const scope = scopeCondition(req);
  return {
    sql: `${scope.sql} AND a.status=? AND EXISTS (
      SELECT 1 FROM approval_steps s
      WHERE s.application_id=a.id AND s.step_order=a.current_step AND s.status='pending'
        AND s.node_type=?
        AND (s.approver_id=? OR (s.approver_id IS NULL AND s.role_required IN (?)))
    )`,
    params: [...scope.params, status, NODE_BY_STATUS[status], req.user.id, roles(req)]
  };
}

router.get('/counts', async (req, res) => {
  const counts = { finance_review: 0, approved: 0, paid: 0, total: 0 };
  for (const status of Object.keys(NODE_BY_STATUS)) {
    const condition = activeCondition(req, status);
    const row = (await query(`SELECT COUNT(*) c FROM applications a WHERE ${condition.sql}`, condition.params))[0];
    counts[status] = Number(row.c || 0);
    counts.total += counts[status];
  }
  res.json(counts);
});

router.get('/queue', async (req, res) => {
  const status = ['finance_review', 'approved', 'paid', 'archived'].includes(req.query.status)
    ? req.query.status : 'finance_review';
  if (status !== 'archived') {
    const condition = activeCondition(req, status);
    const list = await query(`${BASE_SQL} WHERE ${condition.sql} ORDER BY a.id DESC LIMIT 300`, condition.params);
    return res.json({ list, total: list.length, page: 1, pageSize: list.length || 20 });
  }

  const pageSize = [20, 50, 100].includes(Number(req.query.pageSize)) ? Number(req.query.pageSize) : 20;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const scope = scopeCondition(req, true);
  const conditions = ["a.status='archived'", scope.sql];
  const params = [...scope.params];
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (dateRe.test(String(req.query.dateFrom || ''))) {
    conditions.push('a.submitted_at >= ?'); params.push(`${req.query.dateFrom} 00:00:00`);
  }
  if (dateRe.test(String(req.query.dateTo || ''))) {
    conditions.push('a.submitted_at <= ?'); params.push(`${req.query.dateTo} 23:59:59`);
  }
  const title = String(req.query.title || '').trim();
  if (title) { conditions.push('a.title LIKE ?'); params.push(`%${title}%`); }
  const applicant = String(req.query.applicant || '').trim();
  if (applicant) {
    conditions.push('(u.username LIKE ? OR u.name LIKE ?)'); params.push(`%${applicant}%`, `%${applicant}%`);
  }
  const where = ' WHERE ' + conditions.join(' AND ');
  const total = Number((await query(
    `SELECT COUNT(*) c FROM applications a JOIN users u ON u.id=a.applicant_id${where}`, params
  ))[0].c || 0);
  const list = await query(
    `${BASE_SQL}${where} ORDER BY a.submitted_at DESC, a.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  res.json({ list, total, page, pageSize });
});

async function lockCurrent(conn, id, status, nodeType, req, branch) {
  const [rows] = await conn.query('SELECT * FROM applications WHERE id=? FOR UPDATE', [id]);
  const app = rows[0];
  if (!app || app.status !== status) return { error: [409, '该申请不在当前处理环节，可能已被其他人处理，请刷新'] };
  if (branch) {
    if (app.finance_scope !== 'branch') return { error: [403, '该申请不属于分公司财务流程'] };
    if (app.branch_owner_id && !engine.sameId(app.branch_owner_id, req.user.id)) {
      return { error: [403, '该分公司申请已由其他财务人员认领处理'] };
    }
  } else if (app.finance_scope === 'branch') {
    return { error: [403, '总公司出纳/财务不能查看或处理分公司财务申请'] };
  }
  const [steps] = await conn.query(
    'SELECT * FROM approval_steps WHERE application_id=? ORDER BY step_order FOR UPDATE', [app.id]);
  if (branch && !engine.branchFinanceCanAccess(app, steps, req.user)) {
    return { error: [403, '该申请不属于您所属分公司，或已由其他财务人员认领'] };
  }
  const step = engine.currentStep(steps, app.current_step, app.applicant_id);
  if (!step || (step.node_type || 'approval') !== nodeType) return { error: [409, '当前流程节点与操作不匹配，请刷新'] };
  const check = engine.canAct(step, app, req.user);
  if (!check.ok) return { error: [403, check.error] };
  return { app, steps, step };
}

async function claimBranch(conn, app, req, branch) {
  if (!branch) return;
  await conn.query('UPDATE applications SET branch_owner_id=? WHERE id=? AND (branch_owner_id IS NULL OR branch_owner_id=?)',
    [req.user.id, app.id, req.user.id]);
  app.branch_owner_id = req.user.id;
}

// 可配置“出纳审核/分公司财务审核”节点；通过后的去向完全由下一流程节点决定。
router.post('/:id/review', requireBusinessRole('cashier', 'branch_finance'), async (req, res) => {
  const { action, comment } = req.body || {};
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: '非法操作' });
  if (action === 'reject' && !(comment || '').trim()) return res.status(400).json({ error: '驳回必须填写原因' });
  const branch = isBranch(req);
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const current = await lockCurrent(conn, Number(req.params.id), 'finance_review', 'cashier_review', req, branch);
    if (current.error) { await conn.rollback(); return res.status(current.error[0]).json({ error: current.error[1] }); }
    const { app, steps, step } = current;
    await claimBranch(conn, app, req, branch);
    const [updated] = await conn.query(
      "UPDATE approval_steps SET status=?, comment=?, acted_by=?, acted_at=NOW() WHERE id=? AND status='pending'",
      [action === 'approve' ? 'approved' : 'rejected', String(comment || '').trim(), req.user.id, step.id]);
    if (updated.affectedRows !== 1) { await conn.rollback(); return res.status(409).json({ error: '该步骤已处理，请刷新' }); }
    if (action === 'reject') {
      await conn.query("UPDATE applications SET status='rejected', current_step=0, finance_comment=?, finished_at=NOW() WHERE id=?", [comment.trim(), app.id]);
      await conn.query('UPDATE invoices SET dedup_key=NULL WHERE application_id=?', [app.id]);
    }
    const advanced = action === 'approve' ? await engine.advanceWorkflow(conn, app, steps, step) : { status: 'rejected' };
    await auditTx(conn, req, branch ? `branch_review_${action}` : `cashier_${action}`, 'application', app.id,
      { app_no: app.app_no, step: step.step_name, next: advanced.status, comment: String(comment || '').trim() });
    await conn.commit();
    res.json({ ok: true, status: advanced.status });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
});

function normalizePaidAt(v) {
  if (!v) return new Date();
  const s = String(v).replace('T', ' ');
  return s.length === 16 ? `${s}:00` : s;
}

// 总公司出纳保留单笔/合并付款及唯一流水号；分公司财务仅单笔，流水号不需要，付款意见选填并写入节点进度。
async function payApplications(req, res, applicationIds) {
  const branch = isBranch(req);
  const ids = [...new Set((applicationIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length || ids.length > 100 || (branch && ids.length !== 1)) {
    return res.status(400).json({ error: branch ? '分公司财务每次只处理一张申请单' : '请选择 1～100 张待付款申请单' });
  }
  const transactionNo = String(req.body?.transaction_no || '').trim();
  if (!branch && !transactionNo) return res.status(400).json({ error: '交易流水号为必填项' });
  if (transactionNo.length > 100) return res.status(400).json({ error: '交易流水号不能超过 100 个字符' });
  const method = String(req.body?.method || (branch ? '备用金付款' : '银行转账')).trim();
  const remark = String(req.body?.remark || '').trim();
  const paidAt = normalizePaidAt(req.body?.paid_at);
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const [apps] = await conn.query(
      `SELECT * FROM applications WHERE id IN (?) AND status='approved' AND finance_scope=? FOR UPDATE`,
      [ids, branch ? 'branch' : 'hq']);
    if (apps.length !== ids.length) { await conn.rollback(); return res.status(400).json({ error: '所选申请状态或财务范围已变化，请刷新' }); }
    const [existing] = await conn.query('SELECT application_id FROM payments WHERE application_id IN (?)', [ids]);
    if (existing.length) { await conn.rollback(); return res.status(409).json({ error: '所选申请已有付款记录，不能重复付款' }); }
    if (!branch) {
      const [dup] = await conn.query('SELECT id FROM payment_transactions WHERE transaction_no=? FOR UPDATE', [transactionNo]);
      if (dup.length) { await conn.rollback(); return res.status(409).json({ error: `交易流水号 ${transactionNo} 已使用` }); }
    }
    const total = Math.round(apps.reduce((sum, a) => sum + Number(a.amount || 0), 0) * 100) / 100;
    if (!(total > 0)) { await conn.rollback(); return res.status(400).json({ error: '付款合计必须大于 0' }); }
    let transactionId = null;
    if (!branch) {
      const [tr] = await conn.query(
        `INSERT INTO payment_transactions(transaction_no,total_amount,application_count,method,paid_at,operator_id,remark)
         VALUES(?,?,?,?,?,?,?)`, [transactionNo, total, apps.length, method, paidAt, req.user.id, remark]);
      transactionId = tr.insertId;
    }
    for (const app of apps) {
      const current = await lockCurrent(conn, app.id, 'approved', 'payment', req, branch);
      if (current.error) { await conn.rollback(); return res.status(current.error[0]).json({ error: current.error[1] }); }
      await claimBranch(conn, app, req, branch);
      const comment = branch ? remark : [`交易流水号：${transactionNo}`, remark].filter(Boolean).join('；');
      await conn.query(
        `INSERT INTO payments(application_id,amount,method,transaction_no,transaction_id,paid_at,operator_id,remark)
         VALUES(?,?,?,?,?,?,?,?)`, [app.id, app.amount, method, branch ? '' : transactionNo, transactionId, paidAt, req.user.id, remark]);
      const [updated] = await conn.query(
        "UPDATE approval_steps SET status='approved', comment=?, acted_by=?, acted_at=NOW() WHERE id=? AND status='pending'",
        [comment, req.user.id, current.step.id]);
      if (updated.affectedRows !== 1) {
        await conn.rollback();
        return res.status(409).json({ error: '该付款步骤已被处理，请刷新' });
      }
      await engine.advanceWorkflow(conn, app, current.steps, current.step);
    }
    await auditTx(conn, req, branch ? 'branch_pay' : (apps.length > 1 ? 'batch_pay' : 'pay'),
      branch ? 'application' : 'payment_transaction', branch ? ids[0] : transactionId,
      { transaction_no: branch ? '' : transactionNo, application_ids: ids, app_nos: apps.map(a => a.app_no), total, comment: remark });
    await conn.commit();
    res.json({ ok: true, transaction_id: transactionId, transaction_no: branch ? '' : transactionNo, count: apps.length, total });
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: `交易流水号 ${transactionNo} 已使用` });
    throw e;
  } finally { conn.release(); }
}

router.post('/batch-pay', requireBusinessRole('cashier'), async (req, res) => payApplications(req, res, req.body?.application_ids));
router.post('/:id/pay', requireBusinessRole('cashier', 'branch_finance'), async (req, res) => payApplications(req, res, [Number(req.params.id)]));

router.post('/:id/archive', requireBusinessRole('finance', 'branch_finance'), async (req, res) => {
  const branch = isBranch(req);
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const current = await lockCurrent(conn, Number(req.params.id), 'paid', 'archive', req, branch);
    if (current.error) { await conn.rollback(); return res.status(current.error[0]).json({ error: current.error[1] }); }
    const { app, steps, step } = current;
    const [pending] = await conn.query("SELECT COUNT(*) c FROM invoices WHERE application_id=? AND append_status='pending'", [app.id]);
    if (Number(pending[0].c) > 0) { await conn.rollback(); return res.status(409).json({ error: '存在待复核追加发票，请先处理再归档' }); }
    await claimBranch(conn, app, req, branch);
    const comment = String(req.body?.comment || '').trim();
    const [updated] = await conn.query(
      "UPDATE approval_steps SET status='approved', comment=?, acted_by=?, acted_at=NOW() WHERE id=? AND status='pending'",
      [comment, req.user.id, step.id]);
    if (updated.affectedRows !== 1) { await conn.rollback(); return res.status(409).json({ error: '该步骤已处理，请刷新' }); }
    const advanced = await engine.advanceWorkflow(conn, app, steps, step);
    await auditTx(conn, req, branch ? 'branch_archive' : 'archive', 'application', app.id,
      { app_no: app.app_no, step: step.step_name, comment });
    await conn.commit();
    res.json({ ok: true, status: advanced.status });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
});

router.get('/payments', async (req, res) => {
  const scope = scopeCondition(req, true);
  const pageSize = [20, 50, 100].includes(Number(req.query.pageSize)) ? Number(req.query.pageSize) : 20;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const conditions = [scope.sql];
  const params = [...scope.params];
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (dateRe.test(String(req.query.dateFrom || ''))) {
    conditions.push('a.submitted_at >= ?'); params.push(`${req.query.dateFrom} 00:00:00`);
  }
  if (dateRe.test(String(req.query.dateTo || ''))) {
    conditions.push('a.submitted_at <= ?'); params.push(`${req.query.dateTo} 23:59:59`);
  }
  const title = String(req.query.title || '').trim();
  if (title) { conditions.push('a.title LIKE ?'); params.push(`%${title}%`); }
  const applicant = String(req.query.applicant || '').trim();
  if (applicant) {
    conditions.push('(u.username LIKE ? OR u.name LIKE ?)'); params.push(`%${applicant}%`, `%${applicant}%`);
  }
  const whereSql = conditions.join(' AND ');
  const fromSql = `FROM payments p JOIN applications a ON a.id=p.application_id
     JOIN users u ON u.id=a.applicant_id`;
  const total = Number((await query(`SELECT COUNT(*) c ${fromSql} WHERE ${whereSql}`, params))[0].c || 0);
  const list = await query(
    `SELECT p.*, a.app_no, a.title, a.payee_name, u.name AS applicant_name, o.name AS operator_name
     ${fromSql} LEFT JOIN users o ON o.id=p.operator_id
     WHERE ${whereSql} ORDER BY p.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  res.json({ list, total, page, pageSize });
});

module.exports = router;
module.exports.activeCondition = activeCondition;
module.exports.scopeCondition = scopeCondition;
