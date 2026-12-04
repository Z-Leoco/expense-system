const { query } = require('../db');

/**
 * 审批流引擎
 * 核心规则：
 * 1. 严禁审批本人提交的申请 —— 生成步骤时若解析出的审批人就是申请人，
 *    有明确有效替代人则转交；否则该级标记 skipped 并进入下一级，最后一级跳过后进入出纳审核，
 *    不生成 approver_id/role_required 均为 null 的待办。
 * 2. 审批动作时再次校验当前操作人 != 申请人（兜底防御，含角色级审批）。
 * 3. 驳回必须填写原因，整单置为 rejected。
 */

function statusForNode(nodeType) {
  return { approval: 'approving', cashier_review: 'finance_review', payment: 'approved', archive: 'paid' }[nodeType || 'approval'] || 'approving';
}

function sameId(a, b) {
  return a !== null && a !== undefined && b !== null && b !== undefined && Number(a) === Number(b);
}

function isPending(step) {
  return (step.status || 'pending') === 'pending';
}

// 可处理步骤必须有待办状态，且明确指定了非本人的有效审批人或角色。
function isActionableStep(step, applicantId) {
  if (!isPending(step)) return false;
  if (!step.approver_id && !step.role_required) return false;
  return !step.approver_id || !sameId(step.approver_id, applicantId);
}

function nextPendingStep(steps, applicantId, afterOrder = null) {
  const after = afterOrder === null || afterOrder === undefined ? -Infinity : Number(afterOrder);
  return steps
    .filter(s => Number(s.step_order) > after && isActionableStep(s, applicantId))
    .sort((a, b) => Number(a.step_order) - Number(b.step_order))[0] || null;
}

// 入库前的最后规范化：特别覆盖旧版本产生的“原审批人是本人，实际审批人却为 null”的 pending。
function normalizeSteps(steps, applicantId) {
  return steps.map(step => {
    if (!isPending(step)) return step;
    const self = !!step.approver_id && sameId(step.approver_id, applicantId);
    const originalSelf = sameId(step.original_approver_id, applicantId);
    const unassigned = !step.approver_id && !step.role_required;
    if (!self && !unassigned) return step;
    return {
      ...step,
      approver_id: null,
      original_approver_id: step.original_approver_id || (self ? step.approver_id : null),
      role_required: null,
      status: 'skipped',
      comment: self || originalSelf
        ? '审批人及可用替代审批人均为申请人本人或无法确定，本级自审跳过'
        : '审批人未配置、已停用或不存在，本级自动跳过'
    };
  });
}

// 部门优先、金额其次：部门专属流程存在时不再落入通用流程。
function selectMatchingFlow(flows, departmentId, amount, isHr = false) {
  const value = Number(amount);
  const hr = isHr ? 1 : 0;
  const eligible = flows.filter(flow => {
    if (!flow.enabled || Number(flow.min_amount) > value) return false;
    if (Number(flow.is_hr ? 1 : 0) !== hr) return false;
    if (flow.max_amount !== null && flow.max_amount !== undefined && Number(flow.max_amount) < value) return false;
    return true;
  });
  const withDepartments = flow => (flow.department_ids || []).map(Number).filter(id => id > 0);
  const departmental = departmentId === null || departmentId === undefined ? [] : eligible.filter(
    flow => withDepartments(flow).includes(Number(departmentId))
  );
  const candidates = departmental.length ? departmental : eligible.filter(flow => withDepartments(flow).length === 0);
  // 兼容旧数据的重叠区间：金额下限更高、区间更窄、ID 更小的流程优先。
  return candidates.sort((a, b) => {
    const minDiff = Number(b.min_amount) - Number(a.min_amount);
    if (minDiff) return minDiff;
    const aMax = a.max_amount === null || a.max_amount === undefined ? Infinity : Number(a.max_amount);
    const bMax = b.max_amount === null || b.max_amount === undefined ? Infinity : Number(b.max_amount);
    if (aMax !== bMax) return aMax - bMax;
    return Number(a.id) - Number(b.id);
  })[0] || null;
}

async function findMatchingFlow(departmentId, amount, isHr = false) {
  const rows = await query(
    `SELECT f.*, fd.department_id AS bound_department_id
     FROM approval_flows f
     LEFT JOIN approval_flow_departments fd ON fd.flow_id = f.id
     WHERE f.enabled = 1 AND f.is_hr = ? AND f.min_amount <= ? AND (f.max_amount IS NULL OR f.max_amount >= ?)
     ORDER BY f.id`, [isHr ? 1 : 0, amount, amount]
  );
  const byId = new Map();
  for (const row of rows) {
    if (!byId.has(row.id)) {
      const { bound_department_id, ...flow } = row;
      byId.set(row.id, { ...flow, department_ids: [] });
    }
    if (row.bound_department_id) byId.get(row.id).department_ids.push(row.bound_department_id);
  }
  return selectMatchingFlow([...byId.values()], departmentId, amount, isHr);
}

async function activeUserId(userId) {
  if (!userId) return null;
  const rows = await query('SELECT id FROM users WHERE id = ? AND status = 1', [userId]);
  return rows.length ? rows[0].id : null;
}

async function resolveLevelApprover(level, applicant) {
  if (level.approver_type === 'user') {
    return { approverId: await activeUserId(level.approver_user_id), roleRequired: null };
  }
  if (level.approver_type === 'role') {
    return { approverId: null, roleRequired: level.approver_role || null };
  }
  // dept_manager：申请人所在部门负责人，必须仍为启用账号
  if (level.approver_type === 'dept_manager' && applicant.department_id) {
    const rows = await query(
      `SELECT d.manager_id FROM departments d
       JOIN users u ON u.id = d.manager_id AND u.status = 1
       WHERE d.id = ?`, [applicant.department_id]
    );
    if (rows.length) return { approverId: rows[0].manager_id, roleRequired: null };
  }
  return { approverId: null, roleRequired: null };
}

// 为本人或无法解析的指定审批人寻找替代者；替代人也必须是启用的其他账号。
async function resolveSubstitute(level, flow, applicant) {
  const substituteId = await activeUserId(level.substitute_user_id);
  if (substituteId && !sameId(substituteId, applicant.id)) {
    return { approverId: substituteId, via: 'substitute' };
  }
  if (applicant.department_id) {
    const rows = await query(
      `SELECT d.manager_id FROM departments d
       JOIN users u ON u.id = d.manager_id AND u.status = 1
       WHERE d.id = ?`, [applicant.department_id]
    );
    if (rows.length && !sameId(rows[0].manager_id, applicant.id)) {
      return { approverId: rows[0].manager_id, via: 'dept_manager' };
    }
  }
  const fallbackId = await activeUserId(flow.fallback_approver_id);
  if (fallbackId && !sameId(fallbackId, applicant.id)) {
    return { approverId: fallbackId, via: 'fallback' };
  }
  // 不隐式转交任意管理员；无明确可用替代人时跳过本级。
  return null;
}

// 为申请生成审批步骤快照（提交时执行一次）
async function buildSteps(appId, applicant, flow) {
  const levels = await query(
    'SELECT * FROM approval_flow_levels WHERE flow_id = ? ORDER BY level_order ASC',
    [flow.id]
  );
  if (!levels.length) throw new Error('审批流程未配置任何审批级别');
  const steps = [];
  for (const level of levels) {
    let { approverId, roleRequired } = await resolveLevelApprover(level, applicant);
    const selfApproval = sameId(approverId, applicant.id);
    const originalApproverId = selfApproval ? approverId : null;

    // 指定人员/部门负责人为本人或无法解析时，先尝试有效替代人。
    if (level.approver_type !== 'role' && (!approverId || selfApproval)) {
      const sub = await resolveSubstitute(level, flow, applicant);
      if (sub) approverId = sub.approverId;
    }

    // 最终防线：本人、未指定人员/角色、账号失效均不能形成 pending 待办。
    if ((approverId && sameId(approverId, applicant.id)) || (!approverId && !roleRequired)) {
      steps.push({
        step_order: level.level_order,
        node_type: level.node_type || 'approval',
        step_name: level.name || `第 ${level.level_order} 级`,
        approver_id: null,
        original_approver_id: originalApproverId,
        role_required: null,
        status: 'skipped',
        comment: selfApproval
          ? '审批人及可用替代审批人均为申请人本人或无法确定，本级自审跳过'
          : '审批人未配置、已停用或不存在，本级自动跳过'
      });
      continue;
    }
    steps.push({
      step_order: level.level_order,
      node_type: level.node_type || 'approval',
      step_name: level.name || `第 ${level.level_order} 级`,
      approver_id: approverId,
      original_approver_id: originalApproverId,
      role_required: roleRequired,
      status: 'pending',
      comment: ''
    });
  }
  return normalizeSteps(steps, applicant.id);
}

function currentStep(steps, currentOrder, applicantId) {
  return steps.find(s => sameId(s.step_order, currentOrder) && isActionableStep(s, applicantId)) || null;
}

// 判断用户能否处理该步骤（含自审和空审批人的兜底校验）
function canAct(step, application, user) {
  if (!step) return { ok: false, error: '当前没有待审批步骤' };
  if (sameId(user.id, application.applicant_id)) {
    return { ok: false, error: '不能审批本人提交的申请' };
  }
  if (step.approver_id) {
    // 指定审批人不可被 admin 隐式代办，避免越权跳过岗位控制
    if (!sameId(step.approver_id, user.id)) {
      return { ok: false, error: '您不是当前步骤的审批人' };
    }
  } else if (step.role_required) {
    if (!user.roles.includes(step.role_required)) {
      return { ok: false, error: `当前步骤需要「${step.role_required}」角色处理` };
    }
  } else {
    return { ok: false, error: '当前步骤未配置有效审批人，不能形成审批待办' };
  }
  return { ok: true };
}

// 判断流程是否属于分公司财务：任一资金节点指定分公司财务角色或持该角色的人员。
async function detectFinanceScope(steps) {
  const ids = [...new Set(steps.filter(s => (s.node_type || 'approval') !== 'approval' && s.approver_id)
    .map(s => Number(s.approver_id)).filter(Boolean))];
  if (steps.some(s => (s.node_type || 'approval') !== 'approval' && s.role_required === 'branch_finance')) return 'branch';
  if (!ids.length) return 'hq';
  const rows = await query("SELECT DISTINCT user_id FROM user_roles WHERE role='branch_finance' AND user_id IN (?)", [ids]);
  return rows.length ? 'branch' : 'hq';
}

// 分公司财务隔离：角色级节点只开放给本部门（即所属分公司）的财务；
// 跨部门处理必须在资金节点明确指定人员。认领后仅认领人可继续查看和处理。
function branchFinanceCanAccess(app, steps, user) {
  if (!app || app.finance_scope !== 'branch' || !user.roles.includes('branch_finance')) return false;
  if (app.branch_owner_id) return sameId(app.branch_owner_id, user.id);
  return (steps || []).some(step => {
    if ((step.node_type || 'approval') === 'approval') return false;
    if (sameId(step.approver_id, user.id) || sameId(step.acted_by, user.id)) return true;
    return !step.approver_id && step.role_required === 'branch_finance'
      && !!user.department_id && sameId(app.department_id, user.department_id);
  });
}

// 所有节点共用同一推进器：下一节点决定状态；没有归档节点的流程完成后保持 paid/approved，不隐式补节点。
async function advanceWorkflow(conn, app, steps, actedStep) {
  const next = nextPendingStep(steps, app.applicant_id, actedStep.step_order);
  if (next) {
    const status = statusForNode(next.node_type);
    await conn.query(
      'UPDATE applications SET status=?, current_step=?, finished_at=NULL WHERE id=? AND status=?',
      [status, next.step_order, app.id, app.status]
    );
    return { next, status };
  }
  const status = actedStep.node_type === 'archive' ? 'archived'
    : actedStep.node_type === 'payment' ? 'paid' : 'approved';
  await conn.query(
    'UPDATE applications SET status=?, current_step=0, finished_at=NOW() WHERE id=? AND status=?',
    [status, app.id, app.status]
  );
  return { next: null, status };
}

// 单张申请的运行时自愈：启动迁移、详情查看和审批动作共用同一套逻辑。
async function repairApplicationSteps(app) {
  const result = { skipped: 0, advanced: 0, completed: 0, changed: false };
  if (!app || !['approving','finance_review','approved','paid'].includes(app.status)) return result;
  const steps = await query(
    `SELECT s.*, au.id AS active_approver_id
     FROM approval_steps s
     LEFT JOIN users au ON au.id = s.approver_id AND au.status = 1
     WHERE s.application_id = ? ORDER BY s.step_order`, [app.id]
  );
  if (!steps.length) {
    console.error(`[approval] application ${app.id} is approving but has no approval steps; manual check required`);
    return result;
  }

  for (const step of steps) {
    if (!isPending(step)) continue;
    const self = !!step.approver_id && sameId(step.approver_id, app.applicant_id);
    const originalSelf = sameId(step.original_approver_id, app.applicant_id);
    const unassigned = !step.approver_id && !step.role_required;
    const inactive = !!step.approver_id && !step.active_approver_id;
    if (!self && !unassigned && !inactive) continue;

    const originalApproverId = step.original_approver_id || (self ? step.approver_id : null);
    const comment = self || originalSelf
      ? '审批人及可用替代审批人均为申请人本人或无法确定，本级自审跳过'
      : '审批人未配置、已停用或不存在，本级自动跳过';
    await query(
      `UPDATE approval_steps
       SET status='skipped', approver_id=NULL, original_approver_id=?, role_required=NULL,
           comment=?, acted_at=NOW() WHERE id=? AND status='pending'`,
      [originalApproverId, comment, step.id]
    );
    step.status = 'skipped';
    step.approver_id = null;
    step.original_approver_id = originalApproverId;
    step.role_required = null;
    result.skipped++;
    result.changed = true;
  }

  // 当前有效节点优先，绝不因历史补建/残留的更早 pending 把申请倒退。
  // 仅当前节点无效时才向后寻找下一节点。
  const current = steps.find(s => sameId(s.step_order, app.current_step) && isActionableStep(s, app.applicant_id));
  const next = current || nextPendingStep(steps, app.applicant_id, Number(app.current_step) || 0);
  if (next) {
    const status = statusForNode(next.node_type);
    if (!sameId(app.current_step, next.step_order) || app.status !== status) {
      await query('UPDATE applications SET current_step=?, status=? WHERE id=?', [next.step_order, status, app.id]);
      result.advanced = 1;
      result.changed = true;
    }
  } else {
    // 末环节处理人被停用或历史节点失效时，按“跳过该节点”完成当前流程，
    // 不能保留指向 skipped 节点的 current_step，否则单据会从所有待办中消失。
    const finalStatus = app.status === 'approving' || app.status === 'finance_review' ? 'approved' : app.status;
    if (Number(app.current_step) !== 0 || app.status !== finalStatus) {
      await query('UPDATE applications SET status=?, current_step=0, finished_at=NOW() WHERE id=? AND status=?',
        [finalStatus, app.id, app.status]);
      result.completed = 1;
      result.changed = true;
    }
  }
  return result;
}

module.exports = {
  buildSteps, currentStep, canAct, repairApplicationSteps,
  sameId, isActionableStep, nextPendingStep, normalizeSteps,
  selectMatchingFlow, findMatchingFlow,
  statusForNode, detectFinanceScope, branchFinanceCanAccess, advanceWorkflow
};
