const express = require('express');
const { query, getConn } = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const engine = require('../services/approvalEngine');

const router = express.Router();
router.use(authRequired, requireRole('approver'));

// 待我审批：指定给我的步骤 + 我具备的角色的角色级步骤，且申请人不是本人
router.get('/pending', async (req, res) => {
  const roles = req.user.roles.filter(r => ['approver', 'finance', 'admin'].includes(r));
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
  const roles = req.user.roles.filter(r => ['approver', 'finance', 'admin'].includes(r));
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
  let app = (await query('SELECT * FROM applications WHERE id = ?', [req.params.appId]))[0];
  if (!app) return res.status(404).json({ error: '申请不存在' });
  if (app.status === 'approving') {
    const repair = await engine.repairApplicationSteps(app);
    if (repair.changed) app = (await query('SELECT * FROM applications WHERE id = ?', [req.params.appId]))[0];
  }
  if (app.status !== 'approving') return res.status(400).json({ error: '该申请已完成审批并进入出纳审核' });

  const steps = await query('SELECT * FROM approval_steps WHERE application_id = ? ORDER BY step_order', [app.id]);
  const step = engine.currentStep(steps, app.current_step, app.applicant_id);
  const check = engine.canAct(step, app, req.user);
  if (!check.ok) return res.status(403).json({ error: check.error });

  const conn = await getConn();
  try {
    await conn.beginTransaction();
    if (action === 'reject') {
      await conn.query(
        "UPDATE approval_steps SET status='rejected', comment=?, acted_at=NOW() WHERE id=?",
        [comment.trim(), step.id]
      );
      await conn.query(
        "UPDATE applications SET status='rejected', finished_at=NOW() WHERE id=?",
        [app.id]
      );
      await conn.commit();
      await audit(req, 'reject', 'application', app.id, { app_no: app.app_no, step: step.step_name, reason: comment.trim() });
      return res.json({ ok: true, status: 'rejected' });
    }
    // approve
    await conn.query("UPDATE approval_steps SET status='approved', comment=?, acted_at=NOW() WHERE id=?", [(comment || '').trim(), step.id]);
    const next = engine.nextPendingStep(steps, app.applicant_id, step.step_order);
    if (next) {
      await conn.query('UPDATE applications SET current_step=? WHERE id=?', [next.step_order, app.id]);
      await conn.commit();
      await audit(req, 'approve', 'application', app.id, { app_no: app.app_no, step: step.step_name });
      return res.json({ ok: true, status: 'approving', next_step: next.step_name });
    }
    // 全部级别通过 -> 财务审核
    await conn.query("UPDATE applications SET status='finance_review' WHERE id=?", [app.id]);
    await conn.commit();
    await audit(req, 'approve_final', 'application', app.id, { app_no: app.app_no, step: step.step_name });
    res.json({ ok: true, status: 'finance_review' });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

module.exports = router;
