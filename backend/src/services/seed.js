const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { query } = require('../db');
const config = require('../config');

// 首次启动播种：默认部门 + 管理员。
// 不再写入公开固定密码：admin 密码来自 ADMIN_PASSWORD，缺省时随机生成并只打印一次；
// 演示账号必须显式设置 SEED_DEMO_USERS=1 才会创建，避免生产环境残留公开口令。
async function seed() {
  const users = await query('SELECT COUNT(*) AS c FROM users');
  if (users[0].c > 0) return;

  console.log('[seed] 初始化基础数据...');
  const hash = pwd => bcrypt.hashSync(pwd, 10);
  const generatedAdminPassword = config.adminPassword ? '' : crypto.randomBytes(12).toString('base64url');
  const adminPassword = config.adminPassword || generatedAdminPassword;

  await query('INSERT INTO departments(name) VALUES(?),(?),(?)', ['总经办', '财务部', '市场部']);
  await query(
    'INSERT INTO users(username, password_hash, name, department_id, status, must_change_password) VALUES(?,?,?,?,1,1)',
    ['admin', hash(adminPassword), '系统管理员', 1]
  );
  for (const role of ['admin', 'applicant', 'approver', 'cashier', 'finance']) {
    await query('INSERT INTO user_roles(user_id, role) VALUES(?,?)', [1, role]);
  }
  console.log(`[seed] 已创建管理员 admin，首次登录后必须修改密码${generatedAdminPassword ? `，初始密码：${generatedAdminPassword}` : ''}`);

  if (!config.seedDemoUsers) {
    console.log('[seed] 未创建演示账号与默认审批流（需要演示数据时设置 SEED_DEMO_USERS=1）。请先在后台配置部门负责人与审批流程。');
    return;
  }

  // 演示环境：密码同样随机并打印一次，不再使用 Boss@123 等公开口令
  const demoPassword = crypto.randomBytes(9).toString('base64url');
  await query(
    'INSERT INTO users(username, password_hash, name, department_id, status, must_change_password) VALUES(?,?,?,?,1,1),(?,?,?,?,1,1),(?,?,?,?,1,1),(?,?,?,?,1,1)',
    [
      'boss', hash(demoPassword), '总经理', 1,
      'finance', hash(demoPassword), '财务专员', 2,
      'cashier', hash(demoPassword), '出纳专员', 2,
      'demo', hash(demoPassword), '演示员工', 3
    ]
  );
  await query('UPDATE departments SET manager_id = 2 WHERE id IN (1,2,3)');
  const roleRows = [
    [2, 'approver'], [2, 'applicant'],
    [3, 'finance'], [3, 'applicant'],
    [4, 'cashier'], [4, 'applicant'],
    [5, 'applicant']
  ];
  for (const [uid, role] of roleRows) {
    await query('INSERT INTO user_roles(user_id, role) VALUES(?,?)', [uid, role]);
  }
  await query(
    'INSERT INTO approval_flows(name, min_amount, max_amount, fallback_approver_id, enabled) VALUES(?,?,?,?,1)',
    ['默认两级审批流', 0, null, 2]
  );
  await query(
    `INSERT INTO approval_flow_levels
      (flow_id, level_order, node_type, name, approver_type, approver_user_id, approver_role, substitute_user_id)
     VALUES
      (1,1,'approval','部门负责人审批','dept_manager',NULL,NULL,2),
      (1,2,'approval','总经理审批','user',2,NULL,1),
      (1,3,'cashier_review','出纳审核','role',NULL,'cashier',NULL),
      (1,4,'payment','出纳付款登记','role',NULL,'cashier',NULL),
      (1,5,'archive','财务归档','role',NULL,'finance',NULL)`,
    []
  );
  console.log(`[seed] 演示账号 boss/finance/cashier/demo 已创建，统一初始密码：${demoPassword}（仅本次打印）`);
}

module.exports = { seed };
