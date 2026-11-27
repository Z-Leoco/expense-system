const bcrypt = require('bcryptjs');
const { query } = require('../db');
const config = require('../config');

// 首次启动播种：默认部门、管理员、演示角色账号与一条默认审批流
async function seed() {
  const users = await query('SELECT COUNT(*) AS c FROM users');
  if (users[0].c > 0) return;

  console.log('[seed] 初始化基础数据...');
  const hash = pwd => bcrypt.hashSync(pwd, 10);

  await query('INSERT INTO departments(name) VALUES(?),(?),(?)', ['总经办', '财务部', '市场部']);
  await query(
    'INSERT INTO users(username, password_hash, name, department_id, status) VALUES(?,?,?,?,1),(?,?,?,?,1),(?,?,?,?,1),(?,?,?,?,1),(?,?,?,?,1)',
    [
      'admin', hash(config.adminPassword), '系统管理员', 1,
      'boss', hash('Boss@123'), '总经理', 1,
      'finance', hash('Finance@123'), '财务专员', 2,
      'cashier', hash('Cashier@123'), '出纳专员', 2,
      'demo', hash('Demo@123'), '演示员工', 3
    ]
  );
  await query('UPDATE departments SET manager_id = 2 WHERE id IN (1,2,3)');
  const roleRows = [
    [1, 'admin'], [1, 'applicant'], [1, 'approver'], [1, 'cashier'], [1, 'finance'],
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
    "INSERT INTO approval_flow_levels(flow_id, level_order, name, approver_type, approver_user_id, approver_role, substitute_user_id) VALUES (1,1,'部门负责人审批','dept_manager',NULL,NULL,2),(1,2,'总经理审批','user',2,NULL,1)",
    []
  );
  console.log('[seed] 完成。默认账号 admin / ' + config.adminPassword + '（请尽快修改）');
}

module.exports = { seed };
