const express = require('express');
const { query, getConn } = require('../db');
const { authRequired, requireBusinessRole } = require('../middleware/auth');
const { auditTx } = require('../middleware/audit');
const engine = require('../services/approvalEngine');

const router = express.Router();
// 审批接口同时开放给审批人与出纳；出纳仍可被指定为某一级的审批人。
// admin 不因管理员身份隐式获得审批权，保持原有岗位隔离。
router.use(authRequired, requireBusinessRole('approver', 'cashier'));

// 待我审批：指定给我的步骤 + 我具备的角色的角色级步骤，且申请人不是本人
router.get('/pending', async (req, res) => {
  const roles = req.user.roles.filter(r => ['approver', 'cashier', 'finance', 'admin'].includes(r));
  const list = await query(
    `SELECT a.id, a.app_no, a.title, a.amount, a.payee_name, a.submitted_at, a.status, a.type,
            u.name AS applicant_name, d.name AS department_name,
            s.id AS step_id, s.step_name, s.step_order
     FROM approval_steps s
     JOIN applications a ON a.id = s.application_id AND a.current_step = s.step_order AND a.status = 'approving'
     JOIN users u ON u.id = a.applicant_id
     LEFT JOIN departments d ON d.id = a.department_id
     WHERE s.status = 'pending'
       AND a.applicant_id <> ?
       AND (s.approver_id = ? OR (s.approver_id IS NULL AND s.role_required IN (?)))
     ORDER BY a.submitted_at ASC LIMIT 200`,
    [req.user.id, req.user.id, roles.length ? roles : ['']]
  );
  res.json({ list });
});

// 待我审批红点计数（规则与 pending 列表一致）
router.get('/count', async (req, res) => {
  const roles = req.user.roles.filter(r => ['approver', 'cashier', 'finance', 'admin'].includes(r));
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

// 我已办理的审批
router.get('/done', async (req, res) => {
  const list = await query(
    `SELECT a.id, a.app_no, a.title, a.amount, a.status, u.name AS applicant_name,
            s.step_name, s.status AS step_status, s.comment, s.acted_at
     FROM approval_steps s
     JOIN applications a ON a.id = s.application_id
     JOIN users u ON u.id = a.applicant_id
     WHERE s.status IN ('approved','rejected') AND (s.approver_id = ? OR s.original_approver_id = ?)
     ORDER BY s.acted_at DESC LIMIT 200`,
    [req.user.id, req.user.id]
  );
  res.json({ list });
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
    const check = engine.canAct(step, app, req.user);
    if (!check.ok) { await conn.rollback(); return res.status(403).json({ error: check.error }); }

    const nextStepStatus = action === 'reject' ? 'rejected' : 'approved';
    const [updated] = await conn.query(
      "UPDATE approval_steps SET status=?, comment=?, acted_at=NOW() WHERE id=? AND status='pending'",
      [nextStepStatus, (comment || '').trim(), step.id]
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

    const next = engine.nextPendingStep(steps, app.applicant_id, step.step_order);
    if (next) {
      await conn.query('UPDATE applications SET current_step=? WHERE id=? AND status=\'approving\'',
        [next.step_order, app.id]);
      await auditTx(conn, req, 'approve', 'application', app.id, { app_no: app.app_no, step: step.step_name });
      await conn.commit();
      return res.json({ ok: true, status: 'approving', next_step: next.step_name });
    }
    // 全部级别通过 -> 出纳审核
    await conn.query("UPDATE applications SET status='finance_review' WHERE id=? AND status='approving'", [app.id]);
    await auditTx(conn, req, 'approve_final', 'application', app.id, { app_no: app.app_no, step: step.step_name });
    await conn.commit();
    res.json({ ok: true, status: 'finance_review' });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

module.exports = router;
