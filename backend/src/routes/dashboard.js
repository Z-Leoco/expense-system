const express = require('express');
const { query } = require('../db');
const { authRequired } = require('../middleware/auth');
const { activeCondition } = require('./finance');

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
  if (roles.some(r => ['approver', 'cashier', 'finance', 'branch_finance', 'admin'].includes(r))) {
    const roleList = roles.filter(r => ['approver', 'cashier', 'finance', 'branch_finance', 'admin'].includes(r));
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
  if (roles.some(r => ['cashier', 'finance', 'branch_finance'].includes(r))) {
    const branchOnly = roles.includes('branch_finance') && !roles.some(r => ['cashier', 'finance'].includes(r));
    const financeReq = { user: req.user, query: { workspace: branchOnly ? 'branch' : '' }, body: {} };
    for (const status of Object.keys(finance)) {
      const condition = activeCondition(financeReq, status);
      const row = (await query(`SELECT COUNT(*) c FROM applications a WHERE ${condition.sql}`, condition.params))[0];
      finance[status] = Number(row.c || 0);
    }
  }
  if (roles.includes('finance') || roles.includes('admin')) {
    supplementPending = Number((await query(
      `SELECT COUNT(*) c FROM invoices i JOIN applications a ON a.id=i.application_id
       WHERE i.append_status='pending' AND (?=1 OR a.finance_scope='hq' OR a.finance_scope IS NULL)`,
      [roles.includes('admin') ? 1 : 0]
    ))[0].c || 0);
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
