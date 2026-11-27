const express = require('express');
const { query } = require('../db');
const { authRequired } = require('../middleware/auth');

const router = express.Router();
router.use(authRequired);

// 工作台统计
router.get('/summary', async (req, res) => {
  const uid = req.user.id;
  const roles = req.user.roles;
  const myByStatus = await query(
    'SELECT status, COUNT(*) c FROM applications WHERE applicant_id = ? GROUP BY status', [uid]);
  const my = Object.fromEntries(myByStatus.map(r => [r.status, r.c]));

  let pendingApproval = 0;
  if (roles.includes('approver') || roles.includes('cashier') || roles.includes('admin')) {
    const roleList = roles.filter(r => ['approver', 'cashier', 'finance', 'admin'].includes(r));
    const r = await query(
      `SELECT COUNT(*) c FROM approval_steps s
       JOIN applications a ON a.id = s.application_id AND a.current_step = s.step_order
       WHERE s.status = 'pending' AND a.status = 'approving' AND a.applicant_id <> ?
         AND (s.approver_id = ? OR (s.approver_id IS NULL AND s.role_required IN (?)))`,
      [uid, uid, roleList.length ? roleList : ['']]);
    pendingApproval = r[0].c;
  }

  let finance = { finance_review: 0, approved: 0, paid: 0 };
  let supplementPending = 0;
  if (roles.includes('cashier') || roles.includes('finance') || roles.includes('admin')) {
    const rows = await query(
      "SELECT status, COUNT(*) c FROM applications WHERE status IN ('finance_review','approved','paid') GROUP BY status");
    finance = { finance_review: 0, approved: 0, paid: 0, ...Object.fromEntries(rows.map(r => [r.status, r.c])) };
  }
  if (roles.includes('finance') || roles.includes('admin')) {
    supplementPending = (await query(
      "SELECT COUNT(*) c FROM invoices WHERE append_status = 'pending'"
    ))[0].c;
  }

  const recent = await query(
    `SELECT a.id, a.app_no, a.title, a.amount, a.status, a.updated_at, u.name AS applicant_name
     FROM applications a JOIN users u ON u.id = a.applicant_id
     WHERE a.applicant_id = ? ORDER BY a.updated_at DESC LIMIT 8`, [uid]);

  const monthTotal = (await query(
    `SELECT IFNULL(SUM(amount),0) s FROM applications
     WHERE applicant_id = ? AND status IN ('approved','paid','archived')
       AND DATE_FORMAT(COALESCE(submitted_at, created_at), '%Y-%m') = DATE_FORMAT(NOW(), '%Y-%m')`, [uid]))[0].s;

  res.json({ my, pendingApproval, finance, supplementPending, recent, monthTotal });
});

module.exports = router;
