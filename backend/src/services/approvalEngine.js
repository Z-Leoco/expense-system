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
function selectMatchingFlow(flows, departmentId, amount) {
  const value = Number(amount);
  const eligible = flows.filter(flow => {
    if (!flow.enabled || Number(flow.min_amount) > value) return false;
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

async function findMatchingFlow(departmentId, amount) {
  const rows = await query(
    `SELECT f.*, fd.department_id AS bound_department_id
     FROM approval_flows f
     LEFT JOIN approval_flow_departments fd ON fd.flow_id = f.id
     WHERE f.enabled = 1 AND f.min_amount <= ? AND (f.max_amount IS NULL OR f.max_amount >= ?)
     ORDER BY f.id`, [amount, amount]
  );
  const byId = new Map();
  for (const row of rows) {
    if (!byId.has(row.id)) {
      const { bound_department_id, ...flow } = row;
      byId.set(row.id, { ...flow, department_ids: [] });
    }
    if (row.bound_department_id) byId.get(row.id).department_ids.push(row.bound_department_id);
  }
  return selectMatchingFlow([...byId.values()], departmentId, amount);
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
        step_name: level.name || `第 ${level.level_order} 级审批`,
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
      step_name: level.name || `第 ${level.level_order} 级审批`,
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
    if (!sameId(step.approver_id, user.id) && !user.roles.includes('admin')) {
      return { ok: false, error: '您不是当前步骤的审批人' };
    }
  } else if (step.role_required) {
    if (!user.roles.includes(step.role_required) && !user.roles.includes('admin')) {
      return { ok: false, error: `当前步骤需要「${step.role_required}」角色处理` };
    }
  } else {
    return { ok: false, error: '当前步骤未配置有效审批人，不能形成审批待办' };
  }
  return { ok: true };
}

// 单张申请的运行时自愈：启动迁移、详情查看和审批动作共用同一套逻辑。
async function repairApplicationSteps(app) {
  const result = { skipped: 0, advanced: 0, completed: 0, changed: false };
  if (!app || app.status !== 'approving') return result;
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

  const next = nextPendingStep(steps, app.applicant_id);
  if (next) {
    if (!sameId(app.current_step, next.step_order)) {
      await query('UPDATE applications SET current_step=? WHERE id=?', [next.step_order, app.id]);
      result.advanced = 1;
      result.changed = true;
    }
  } else {
    await query("UPDATE applications SET status='finance_review', current_step=0 WHERE id=? AND status='approving'", [app.id]);
    result.completed = 1;
    result.changed = true;
  }
  return result;
}

module.exports = {
  buildSteps, currentStep, canAct, repairApplicationSteps,
  sameId, isActionableStep, nextPendingStep, normalizeSteps,
  selectMatchingFlow, findMatchingFlow
};
