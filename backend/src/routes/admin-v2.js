const express = require('express');
const bcrypt = require('bcryptjs');
const { query, getConn } = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');

const router = express.Router();
router.use(authRequired);

const ROLES = ['applicant', 'approver', 'cashier', 'finance', 'branch_finance', 'admin'];
const NODE_TYPES = ['approval', 'cashier_review', 'payment', 'archive'];

function pagination(req, allowed, defaultSize) {
  const requested = Number(req.query.pageSize);
  const pageSize = allowed.includes(requested) ? requested : defaultSize;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  return { page, pageSize, offset: (page - 1) * pageSize };
}

// ---------- 用户管理 ----------
router.get('/users', requireRole('admin'), async (req, res) => {
  const paginated = req.query.paginate === '1';
  const { page, pageSize, offset } = pagination(req, [20, 50, 100], 20);
  let sql = `SELECT u.id, u.username, u.name, u.email, u.phone, u.department_id, u.status, u.created_at,
            d.name AS department_name,
            GROUP_CONCAT(r.role) AS roles
     FROM users u
     LEFT JOIN departments d ON d.id = u.department_id
     LEFT JOIN user_roles r ON r.user_id = u.id
     GROUP BY u.id ORDER BY u.id`;
  const params = [];
  if (paginated) { sql += ' LIMIT ? OFFSET ?'; params.push(pageSize, offset); }
  const users = await query(sql, params);
  const total = paginated ? Number((await query('SELECT COUNT(*) c FROM users'))[0].c || 0) : users.length;
  res.json({ list: users.map(u => ({ ...u, roles: u.roles ? u.roles.split(',') : [] })), total, page, pageSize });
});

router.post('/users', requireRole('admin'), async (req, res) => {
  const b = req.body || {};
  if (!b.username || !b.name || !b.password) return res.status(400).json({ error: '用户名、姓名、初始密码为必填' });
  if (b.password.length < 8) return res.status(400).json({ error: '初始密码至少 8 位' });
  const roles = (b.roles || ['applicant']).filter(r => ROLES.includes(r));
  if (!roles.length) return res.status(400).json({ error: '至少选择一个角色' });
  const conn = await getConn();
  try {
    await conn.beginTransaction();
    const [existing] = await conn.query('SELECT * FROM users WHERE username = ? FOR UPDATE', [b.username]);
    let userId;
    let recovered = false;
    if (existing.length) {
      const [roleRows] = await conn.query('SELECT COUNT(*) c FROM user_roles WHERE user_id = ?', [existing[0].id]);
      if (roleRows[0].c > 0) {
        await conn.rollback();
        return res.status(409).json({ error: '用户名已存在' });
      }
      // 兼容旧版本角色写入失败留下的无角色账号：重试创建时补全资料与角色
      userId = existing[0].id;
      recovered = true;
      await conn.query(
        'UPDATE users SET password_hash=?, name=?, email=?, phone=?, department_id=?, status=1 WHERE id=?',
        [bcrypt.hashSync(b.password, 10), b.name, b.email || '', b.phone || '', b.department_id || null, userId]
      );
    } else {
      const [r] = await conn.query(
        'INSERT INTO users(username, password_hash, name, email, phone, department_id) VALUES(?,?,?,?,?,?)',
        [b.username, bcrypt.hashSync(b.password, 10), b.name, b.email || '', b.phone || '', b.department_id || null]
      );
      userId = r.insertId;
    }
    for (const role of roles) await conn.query('INSERT INTO user_roles(user_id, role) VALUES(?,?)', [userId, role]);
    await conn.commit();
    await audit(req, recovered ? 'recover_user' : 'create_user', 'user', userId, { username: b.username, roles });
    res.json({ id: userId, recovered });
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: '用户名已存在' });
    throw e;
  } finally {
    conn.release();
  }
});

router.put('/users/:id', requireRole('admin'), async (req, res) => {
  const b = req.body || {};
  const user = (await query('SELECT * FROM users WHERE id = ?', [req.params.id]))[0];
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const username = String(b.username ?? user.username).trim();
  if (!username || username.length > 50) return res.status(400).json({ error: '用户名不能为空且不能超过 50 个字符' });
  if (username !== user.username) {
    const exists = await query('SELECT id FROM users WHERE username = ? AND id <> ?', [username, user.id]);
    if (exists.length) return res.status(409).json({ error: '用户名已存在，请使用其他用户名' });
  }
  await query('UPDATE users SET username=?, name=?, email=?, phone=?, department_id=?, status=? WHERE id=?',
    [username, b.name ?? user.name, b.email ?? user.email, b.phone ?? user.phone,
     b.department_id !== undefined ? b.department_id : user.department_id,
     b.status !== undefined ? (b.status ? 1 : 0) : user.status, user.id]);
  if (Array.isArray(b.roles)) {
    const roles = b.roles.filter(r => ROLES.includes(r));
    if (!roles.length) return res.status(400).json({ error: '至少选择一个角色' });
    await query('DELETE FROM user_roles WHERE user_id = ?', [user.id]);
    for (const role of roles) await query('INSERT INTO user_roles(user_id, role) VALUES(?,?)', [user.id, role]);
  }
  if (b.password) {
    if (b.password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });
    await query('UPDATE users SET password_hash=?, must_change_password=1 WHERE id=?', [bcrypt.hashSync(b.password, 10), user.id]);
  }
  // 角色、启停状态或密码发生变化时，吊销该用户全部旧会话
  const statusChanged = b.status !== undefined && Number(b.status ? 1 : 0) !== Number(user.status);
  if (statusChanged || Array.isArray(b.roles) || b.password) {
    await query('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [user.id]);
  }
  await audit(req, 'update_user', 'user', user.id,
    { old_username: user.username, username, name: b.name ?? user.name });
  res.json({ ok: true });
});

// 删除用户：不能删除自己；有业务数据的用户改为停用（保留审计与历史单据关联）
router.delete('/users/:id', requireRole('admin'), async (req, res) => {
  const user = (await query('SELECT * FROM users WHERE id = ?', [req.params.id]))[0];
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (user.id === req.user.id) return res.status(400).json({ error: '不能删除当前登录账号' });

  const [apps, steps, pays, mgr] = await Promise.all([
    query('SELECT COUNT(*) c FROM applications WHERE applicant_id = ?', [user.id]),
    query('SELECT COUNT(*) c FROM approval_steps WHERE approver_id = ? OR original_approver_id = ? OR acted_by = ?', [user.id, user.id, user.id]),
    query('SELECT COUNT(*) c FROM payments WHERE operator_id = ?', [user.id]),
    query('SELECT COUNT(*) c FROM departments WHERE manager_id = ?', [user.id])
  ]);
  const used = apps[0].c + steps[0].c + pays[0].c + mgr[0].c;
  if (used > 0) {
    await query('UPDATE users SET status = 0, token_version = token_version + 1 WHERE id = ?', [user.id]);
    await audit(req, 'disable_user', 'user', user.id, { username: user.username, reason: '有业务数据，删除改为停用' });
    return res.json({ ok: true, disabled: true, message: `该用户存在 ${used} 条关联业务数据，已改为停用（历史单据保留）` });
  }
  await query('DELETE FROM user_roles WHERE user_id = ?', [user.id]);
  await query('DELETE FROM users WHERE id = ?', [user.id]);
  await audit(req, 'delete_user', 'user', user.id, { username: user.username });
  res.json({ ok: true, disabled: false });
});

// ---------- 部门管理 ----------
router.get('/departments', requireRole('admin', 'approver'), async (req, res) => {
  const paginated = req.query.paginate === '1';
  const { page, pageSize, offset } = pagination(req, [20, 50, 100], 20);
  let sql = `SELECT d.*, u.name AS manager_name,
       (SELECT COUNT(*) FROM users x WHERE x.department_id = d.id) AS user_count
     FROM departments d LEFT JOIN users u ON u.id = d.manager_id ORDER BY d.id`;
  const params = [];
  if (paginated) { sql += ' LIMIT ? OFFSET ?'; params.push(pageSize, offset); }
  const list = await query(sql, params);
  const total = paginated ? Number((await query('SELECT COUNT(*) c FROM departments'))[0].c || 0) : list.length;
  res.json({ list, total, page, pageSize });
});

router.post('/departments', requireRole('admin'), async (req, res) => {
  const { name, parent_id, manager_id } = req.body || {};
  if (!name) return res.status(400).json({ error: '部门名称必填' });
  const r = await query('INSERT INTO departments(name, parent_id, manager_id) VALUES(?,?,?)',
    [name, parent_id || null, manager_id || null]);
  await audit(req, 'create_department', 'department', r.insertId, { name });
  res.json({ id: r.insertId });
});

router.put('/departments/:id', requireRole('admin'), async (req, res) => {
  const { name, parent_id, manager_id } = req.body || {};
  await query('UPDATE departments SET name=COALESCE(?,name), parent_id=?, manager_id=? WHERE id=?',
    [name || null, parent_id || null, manager_id || null, req.params.id]);
  await audit(req, 'update_department', 'department', req.params.id, { name });
  res.json({ ok: true });
});

router.delete('/departments/:id', requireRole('admin'), async (req, res) => {
  const [used, flowUsed] = await Promise.all([
    query('SELECT COUNT(*) c FROM users WHERE department_id = ?', [req.params.id]),
    query('SELECT COUNT(*) c FROM approval_flow_departments WHERE department_id = ?', [req.params.id])
  ]);
  if (used[0].c > 0) return res.status(400).json({ error: '部门下仍有用户，无法删除' });
  if (flowUsed[0].c > 0) return res.status(400).json({ error: '该部门仍绑定审批流程，请先在审批流程配置中取消绑定' });
  await query('DELETE FROM departments WHERE id = ?', [req.params.id]);
  await audit(req, 'delete_department', 'department', req.params.id, {});
  res.json({ ok: true });
});

// ---------- 审批流程配置 ----------
function cleanDepartmentIds(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(Number)
    .filter(id => Number.isInteger(id) && id > 0))];
}

async function getFlowDepartments(flowId) {
  return query(
    `SELECT d.id, d.name FROM approval_flow_departments fd
     JOIN departments d ON d.id = fd.department_id
     WHERE fd.flow_id = ? ORDER BY d.id`, [flowId]
  );
}

async function invalidDepartmentIds(ids) {
  if (!ids.length) return [];
  const rows = await query('SELECT id FROM departments WHERE id IN (?)', [ids]);
  return ids.filter(id => !rows.some(row => Number(row.id) === id));
}

// 只禁止同一作用域内的重叠：部门专属流程与通用流程允许重叠，部门专属优先。
async function findFlowRangeConflict({ flowId, minAmount, maxAmount, enabled, departmentIds, isHr = 0 }) {
  if (!enabled) return null;
  const rows = await query(
    `SELECT f.id, f.name, f.min_amount, f.max_amount, fd.department_id, d.name AS department_name
     FROM approval_flows f
     LEFT JOIN approval_flow_departments fd ON fd.flow_id = f.id
     LEFT JOIN departments d ON d.id = fd.department_id
     WHERE f.enabled = 1 AND f.id <> ? ORDER BY f.id`, [flowId || 0]
  );
  const flows = new Map();
  for (const row of rows) {
    if (!flows.has(row.id)) {
      flows.set(row.id, {
        id: row.id, name: row.name, min_amount: row.min_amount, max_amount: row.max_amount,
        is_hr: row.is_hr, departments: []
      });
    }
    if (row.department_id) {
      flows.get(row.id).departments.push({ id: row.department_id, name: row.department_name });
    }
  }
  for (const other of flows.values()) {
    if (Number(other.is_hr || 0) !== Number(isHr || 0)) continue;
    const otherIds = other.departments.map(d => Number(d.id));
    const sharedIds = departmentIds.length
      ? departmentIds.filter(id => otherIds.includes(id))
      : (otherIds.length ? [] : [0]);
    if (!sharedIds.length) continue;
    const overlaps = (maxAmount === null || Number(other.min_amount) <= maxAmount)
      && (other.max_amount === null || Number(other.max_amount) >= minAmount);
    if (!overlaps) continue;
    return {
      name: other.name, min_amount: other.min_amount, max_amount: other.max_amount,
      departmentNames: departmentIds.length
        ? other.departments.filter(d => sharedIds.includes(Number(d.id))).map(d => d.name)
        : []
    };
  }
  return null;
}

function rangeConflictMessage(conflict) {
  const scope = conflict.departmentNames.length
    ? `部门「${conflict.departmentNames.join('、')}」`
    : '通用流程范围';
  return `金额区间与流程「${conflict.name}」在${scope}重叠（${conflict.min_amount}～${conflict.max_amount ?? '不限'}）。请调整为不重叠区间、修改适用部门，或停用冲突流程。`;
}

async function replaceFlowDepartments(flowId, departmentIds) {
  await query('DELETE FROM approval_flow_departments WHERE flow_id = ?', [flowId]);
  for (const departmentId of departmentIds) {
    await query('INSERT INTO approval_flow_departments(flow_id, department_id) VALUES(?,?)', [flowId, departmentId]);
  }
}

async function validateFlowLevels(levels) {
  const allowedRoles = ['approver', 'cashier', 'finance', 'branch_finance', 'admin'];
  const financeRoles = {
    cashier_review: ['cashier', 'branch_finance'],
    payment: ['cashier', 'branch_finance'],
    archive: ['finance', 'branch_finance']
  };
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i] || {};
    const label = `第 ${i + 1} 级`;
    const nodeType = level.node_type || 'approval';
    if (!NODE_TYPES.includes(nodeType)) return `${label}的节点类型无效`;
    if (!['user', 'role', 'dept_manager'].includes(level.approver_type)) return `${label}的审批人类型无效`;
    if (nodeType !== 'approval' && level.approver_type === 'dept_manager') {
      return `${label}为资金/归档节点，请指定具有相应岗位角色的人员或角色`;
    }
    if (level.approver_type === 'role') {
      if (!allowedRoles.includes(level.approver_role)) return `${label}必须选择有效的审批角色`;
      if (financeRoles[nodeType] && !financeRoles[nodeType].includes(level.approver_role)) {
        return `${label}的角色与节点类型不匹配，审核/付款需出纳或分公司财务，归档需财务或分公司财务`;
      }
    }
    if (level.approver_type === 'user') {
      const userId = Number(level.approver_user_id);
      if (!Number.isInteger(userId) || userId <= 0) return `${label}必须选择指定人员`;
      const user = (await query('SELECT id FROM users WHERE id=? AND status=1', [userId]))[0];
      if (!user) return `${label}所选人员不存在或已停用`;
      if (financeRoles[nodeType]) {
        const assignedRoles = (await query('SELECT role FROM user_roles WHERE user_id=?', [userId])).map(r => r.role);
        if (!financeRoles[nodeType].some(r => assignedRoles.includes(r))) {
          return `${label}所选人员没有该节点所需岗位角色，请先在用户管理中分配出纳、财务或分公司财务角色`;
        }
      }
    }
  }
  return null;
}

router.get('/flows', requireRole('admin', 'approver'), async (req, res) => {
  const flows = await query(
    `SELECT f.*, u.name AS fallback_approver_name FROM approval_flows f
     LEFT JOIN users u ON u.id = f.fallback_approver_id ORDER BY f.id`
  );
  for (const f of flows) {
    f.departments = await getFlowDepartments(f.id);
    f.department_ids = f.departments.map(d => d.id);
    f.levels = await query(
      `SELECT l.*, u.name AS approver_name, s.name AS substitute_name
       FROM approval_flow_levels l
       LEFT JOIN users u ON u.id = l.approver_user_id
       LEFT JOIN users s ON s.id = l.substitute_user_id
       WHERE l.flow_id = ? ORDER BY l.level_order`, [f.id]);
  }
  res.json({ list: flows });
});

router.post('/flows', requireRole('admin'), async (req, res) => {
  const b = req.body || {};
  if (!b.name || !Array.isArray(b.levels) || !b.levels.length) {
    return res.status(400).json({ error: '流程名称与至少一级审批为必填' });
  }
  const levelError = await validateFlowLevels(b.levels);
  if (levelError) return res.status(400).json({ error: levelError });
  const minAmount = Number(b.min_amount ?? 0);
  const maxAmount = b.max_amount === null || b.max_amount === undefined || b.max_amount === ''
    ? null : Number(b.max_amount);
  if (!Number.isFinite(minAmount) || minAmount < 0
      || (maxAmount !== null && (!Number.isFinite(maxAmount) || maxAmount < minAmount))) {
    return res.status(400).json({ error: '金额区间无效：下限不能小于 0，上限不能小于下限' });
  }
  const departmentIds = cleanDepartmentIds(b.department_ids);
  const invalidIds = await invalidDepartmentIds(departmentIds);
  if (invalidIds.length) return res.status(400).json({ error: '所选部门不存在，请刷新后重试' });
  const enabled = b.enabled === false ? 0 : 1;
  const isHr = b.is_hr ? 1 : 0;
  const conflict = await findFlowRangeConflict({ flowId: 0, minAmount, maxAmount, enabled, departmentIds, isHr });
  if (conflict) return res.status(409).json({ error: rangeConflictMessage(conflict) });

  const r = await query(
    'INSERT INTO approval_flows(name, min_amount, max_amount, fallback_approver_id, enabled, is_hr) VALUES(?,?,?,?,?,?)',
    [b.name, minAmount, maxAmount, b.fallback_approver_id || null, enabled, isHr]
  );
  for (let i = 0; i < b.levels.length; i++) {
    const l = b.levels[i];
    await query(
      'INSERT INTO approval_flow_levels(flow_id, level_order, node_type, name, approver_type, approver_user_id, approver_role, substitute_user_id) VALUES(?,?,?,?,?,?,?,?)',
      [r.insertId, i + 1, NODE_TYPES.includes(l.node_type) ? l.node_type : 'approval', l.name || '', l.approver_type, l.approver_user_id || null, l.approver_role || null, l.substitute_user_id || null]
    );
  }
  await replaceFlowDepartments(r.insertId, departmentIds);
  await audit(req, 'create_flow', 'flow', r.insertId, { name: b.name, department_ids: departmentIds });
  res.json({ id: r.insertId });
});

router.put('/flows/:id', requireRole('admin'), async (req, res) => {
  const b = req.body || {};
  const flow = (await query('SELECT * FROM approval_flows WHERE id = ?', [req.params.id]))[0];
  if (!flow) return res.status(404).json({ error: '流程不存在' });
  if (Array.isArray(b.levels) && !b.levels.length) {
    return res.status(400).json({ error: '至少保留一级审批' });
  }
  if (Array.isArray(b.levels)) {
    const levelError = await validateFlowLevels(b.levels);
    if (levelError) return res.status(400).json({ error: levelError });
  }
  const minAmount = b.min_amount !== null && b.min_amount !== undefined && b.min_amount !== ''
    ? Number(b.min_amount) : Number(flow.min_amount);
  const maxAmount = b.max_amount === undefined
    ? (flow.max_amount === null ? null : Number(flow.max_amount))
    : (b.max_amount === null || b.max_amount === '' ? null : Number(b.max_amount));
  if (!Number.isFinite(minAmount) || minAmount < 0
      || (maxAmount !== null && (!Number.isFinite(maxAmount) || maxAmount < minAmount))) {
    return res.status(400).json({ error: '金额区间无效：下限不能小于 0，上限不能小于下限' });
  }
  const currentDepartments = await getFlowDepartments(flow.id);
  const departmentIds = Array.isArray(b.department_ids)
    ? cleanDepartmentIds(b.department_ids) : currentDepartments.map(d => d.id);
  const invalidIds = await invalidDepartmentIds(departmentIds);
  if (invalidIds.length) return res.status(400).json({ error: '所选部门不存在，请刷新后重试' });
  const enabled = b.enabled === undefined ? Number(flow.enabled) : (b.enabled ? 1 : 0);
  const isHr = b.is_hr === undefined ? Number(flow.is_hr || 0) : (b.is_hr ? 1 : 0);
  const conflict = await findFlowRangeConflict({ flowId: flow.id, minAmount, maxAmount, enabled, departmentIds, isHr });
  if (conflict) return res.status(409).json({ error: rangeConflictMessage(conflict) });

  const name = b.name ?? flow.name;
  const fallbackApproverId = b.fallback_approver_id !== undefined
    ? (b.fallback_approver_id || null) : flow.fallback_approver_id;
  await query(
    'UPDATE approval_flows SET name=?, min_amount=?, max_amount=?, fallback_approver_id=?, enabled=?, is_hr=? WHERE id=?',
    [name, minAmount, maxAmount, fallbackApproverId, enabled, isHr, flow.id]
  );
  if (Array.isArray(b.levels)) {
    await query('DELETE FROM approval_flow_levels WHERE flow_id = ?', [flow.id]);
    for (let i = 0; i < b.levels.length; i++) {
      const l = b.levels[i];
      await query(
        'INSERT INTO approval_flow_levels(flow_id, level_order, node_type, name, approver_type, approver_user_id, approver_role, substitute_user_id) VALUES(?,?,?,?,?,?,?,?)',
        [flow.id, i + 1, NODE_TYPES.includes(l.node_type) ? l.node_type : 'approval', l.name || '', l.approver_type, l.approver_user_id || null, l.approver_role || null, l.substitute_user_id || null]
      );
    }
  }
  await replaceFlowDepartments(flow.id, departmentIds);
  await audit(req, 'update_flow', 'flow', flow.id, { name, department_ids: departmentIds });
  res.json({ ok: true });
});

router.delete('/flows/:id', requireRole('admin'), async (req, res) => {
  const used = await query('SELECT COUNT(*) c FROM applications WHERE flow_id = ?', [req.params.id]);
  if (used[0].c > 0) {
    await query('UPDATE approval_flows SET enabled = 0 WHERE id = ?', [req.params.id]);
    return res.json({ ok: true, note: '流程已被历史申请引用，已改为停用' });
  }
  await query('DELETE FROM approval_flow_levels WHERE flow_id = ?', [req.params.id]);
  await query('DELETE FROM approval_flow_departments WHERE flow_id = ?', [req.params.id]);
  await query('DELETE FROM approval_flows WHERE id = ?', [req.params.id]);
  await audit(req, 'delete_flow', 'flow', req.params.id, {});
  res.json({ ok: true });
});

// ---------- 审计日志 ----------
router.get('/audit-logs', requireRole('admin'), async (req, res) => {
  const kw = (`${req.query.q || ''}`).trim();
  const { page, pageSize, offset } = pagination(req, [50, 100, 200], 50);
  let where = '';
  const params = [];
  if (kw) {
    where = ' WHERE user_name LIKE ? OR action LIKE ? OR entity_id LIKE ? OR detail LIKE ?';
    const like = `%${kw}%`;
    params.push(like, like, like, like);
  }
  const total = Number((await query(`SELECT COUNT(*) c FROM audit_logs${where}`, params))[0].c || 0);
  const list = await query(
    `SELECT * FROM audit_logs${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );
  res.json({ list, total, page, pageSize });
});

// 用户选项（供下拉）：仅系统管理员与审批人可枚举，避免全员拉取公司账号清单
router.get('/user-options', requireRole('admin', 'approver'), async (req, res) => {
  const list = await query(
    `SELECT u.id, u.name, u.username, d.name AS department_name,
            GROUP_CONCAT(r.role) AS roles
     FROM users u LEFT JOIN departments d ON d.id = u.department_id
     LEFT JOIN user_roles r ON r.user_id = u.id
     WHERE u.status = 1 GROUP BY u.id ORDER BY u.id`
  );
  res.json({ list });
});

module.exports = router;
