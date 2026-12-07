const express = require('express');
const { query, getConn } = require('../db');
const { authRequired, requireBusinessRole } = require('../middleware/auth');
const { auditTx } = require('../middleware/audit');
const engine = require('../services/approvalEngine');

const router = express.Router();
// 只有实际持有待办所需岗位角色的账号才能进入；能否处理仍由 canAct 按步骤快照校验。
// admin 在此被显式列出也只表示“可被明确指定为审批人”，不会获得其他角色的隐式代办权。
router.use(authRequired, requireBusinessRole('approver', 'cashier', 'finance', 'branch_finance', 'admin'));

// 待我审批：指定给我的步骤 + 我具备的角色的角色级步骤，且申请人不是本人
router.get('/pending', async (req, res) => {
  const roles = req.user.roles.filter(r => ['approver', 'cashier', 'finance', 'branch_finance', 'admin'].includes(r));
  const pageSize = [20, 50, 100].includes(Number(req.query.pageSize)) ? Number(req.query.pageSize) : 20;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const fromSql = `FROM approval_steps s
     JOIN applications a ON a.id = s.application_id AND a.current_step = s.step_order AND a.status = 'approving'
     JOIN users u ON u.id = a.applicant_id
     LEFT JOIN departments d ON d.id = a.department_id`;
  const whereSql = `WHERE s.status = 'pending'
       AND a.applicant_id <> ?
       AND (s.approver_id = ? OR (s.approver_id IS NULL AND s.role_required IN (?)))`;
  const params = [req.user.id, req.user.id, roles.length ? roles : ['']];
  const total = Number((await query(`SELECT COUNT(*) c ${fromSql} ${whereSql}`, params))[0].c || 0);
  const list = await query(
    `SELECT a.id, a.app_no, a.title, a.amount, a.payee_name, a.submitted_at, a.status, a.type,
            u.name AS applicant_name, d.name AS department_name,
            s.id AS step_id, s.step_name, s.step_order
     ${fromSql} ${whereSql}
     ORDER BY a.submitted_at ASC, s.id ASC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  res.json({ list, total, page, pageSize });
});

// 待我审批红点计数（规则与 pending 列表一致）
router.get('/count', async (req, res) => {
  const roles = req.user.roles.filter(r => ['approver', 'cashier', 'finance', 'branch_finance', 'admin'].includes(r));
  const rows = await query(
    `SELECT COUNT(*) c
     FROM approval_steps s
     JOIN applications a ON a.id = s.application_id AND a.current_step = s.step_order AND a.status = 'approving'
     WHERE s.status = 'pending' AND a.applicant_id <> ?
       AND (s.approver_id = ? OR (s.approver_id IS NULL AND s.role_required IN (?)))`,
    [req.user.id, req.user.id, roles.length ? roles : ['']]
  );
  res.json({ count: Number(rows[0].c || 0) });
});

// 我已办理的审批：处理日期、标题模糊、申请人姓名/账号筛选，后端分页。
router.get('/done', async (req, res) => {
  const pageSize = [20, 50, 100].includes(Number(req.query.pageSize)) ? Number(req.query.pageSize) : 20;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const fromSql = `FROM approval_steps s
     JOIN applications a ON a.id = s.application_id
     JOIN users u ON u.id = a.applicant_id`;
  const conditions = ["s.status IN ('approved','rejected')", '(s.acted_by = ? OR s.approver_id = ? OR s.original_approver_id = ?)'];
  const params = [req.user.id, req.user.id, req.user.id];
  const date = String(req.query.date || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) { conditions.push('DATE(s.acted_at)=?'); params.push(date); }
  const title = String(req.query.title || '').trim();
  if (title) { conditions.push('a.title LIKE ?'); params.push(`%${title}%`); }
  const applicant = String(req.query.applicant || '').trim();
  if (applicant) {
    conditions.push('(u.name LIKE ? OR u.username LIKE ?)');
    params.push(`%${applicant}%`, `%${applicant}%`);
  }
  const whereSql = 'WHERE ' + conditions.join(' AND ');
  const total = Number((await query(`SELECT COUNT(*) c ${fromSql} ${whereSql}`, params))[0].c || 0);
  const list = await query(
    `SELECT a.id, a.app_no, a.title, a.amount, a.status, u.name AS applicant_name,
            s.id AS step_id, s.step_name, s.status AS step_status, s.comment, s.acted_at
     ${fromSql} ${whereSql}
     ORDER BY s.acted_at DESC, s.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  res.json({ list, total, page, pageSize });
});

// 审批动作：approve / reject（驳回必须填原因）
router.post('/:appId/act', async (req, res) => {
  const { action, comment } = req.body || {};
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: '非法操作' });
  if (action === 'reject' && !(comment || '').trim()) {
    return res.status(400).json({ error: '驳回必须填写原因' });
  }
  // 运行时自愈在加锁前执行；真正的状态判断与写入全部在同一事务内完成
  const before = (await query('SELECT * FROM applications WHERE id = ?', [req.params.appId]))[0];
  if (!before) return res.status(404).json({ error: '申请不存在' });
  if (before.status === 'approving') await engine.repairApplicationSteps(before);

  const conn = await getConn();
  try {
    await conn.beginTransaction();
    // 行锁：并发审批/撤回/出纳操作必须串行，先到先得
    const [appRows] = await conn.query('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.appId]);
    const app = appRows[0];
    if (!app) { await conn.rollback(); return res.status(404).json({ error: '申请不存在' }); }
    if (app.status !== 'approving') {
      await conn.rollback();
      return res.status(409).json({ error: '该申请不在审批中，可能已被其他人处理或撤回，请刷新' });
    }
    const [steps] = await conn.query(
      'SELECT * FROM approval_steps WHERE application_id = ? ORDER BY step_order FOR UPDATE', [app.id]);
    const step = engine.currentStep(steps, app.current_step, app.applicant_id);
    if (step && (step.node_type || 'approval') !== 'approval') {
      await conn.rollback(); return res.status(409).json({ error: '当前为资金/归档节点，请在对应财务工作台处理' });
    }
    const check = engine.canAct(step, app, req.user);
    if (!check.ok) { await conn.rollback(); return res.status(403).json({ error: check.error }); }

    const nextStepStatus = action === 'reject' ? 'rejected' : 'approved';
    const [updated] = await conn.query(
      "UPDATE approval_steps SET status=?, comment=?, acted_by=?, acted_at=NOW() WHERE id=? AND status='pending'",
      [nextStepStatus, (comment || '').trim(), req.user.id, step.id]
    );
    if (updated.affectedRows !== 1) {
      await conn.rollback();
      return res.status(409).json({ error: '该审批步骤已被处理，请刷新后再操作' });
    }

    if (action === 'reject') {
      await conn.query(
        "UPDATE applications SET status='rejected', finished_at=NOW() WHERE id=? AND status='approving'", [app.id]);
      // 驳回后释放发票号码占用，申请人修正后可重新提交
      await conn.query('UPDATE invoices SET dedup_key = NULL WHERE application_id = ?', [app.id]);
      await auditTx(conn, req, 'reject', 'application', app.id,
        { app_no: app.app_no, step: step.step_name, reason: comment.trim() });
      await conn.commit();
      return res.json({ ok: true, status: 'rejected' });
    }

    const advanced = await engine.advanceWorkflow(conn, app, steps, step);
    await auditTx(conn, req, advanced.next ? 'approve' : 'approve_final', 'application', app.id,
      { app_no: app.app_no, step: step.step_name, next: advanced.status });
    await conn.commit();
    res.json({ ok: true, status: advanced.status, next_step: advanced.next?.step_name || null });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

module.exports = router;
