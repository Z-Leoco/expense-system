const { query } = require('./db');
const { decodeOriginalName } = require('./utils/upload');
const engine = require('./services/approvalEngine');

/**
 * 修正历史数据中被 latin1 误解码的中文文件名（旧版本上传的附件/发票）。
 * 幂等：修好后的名称含真正的多字节字符，再次执行不会被改动。
 */
async function fixLegacyFileNames() {
  let fixed = 0;
  for (const table of ['invoices', 'attachments']) {
    const rows = await query(`SELECT id, original_name FROM ${table} WHERE original_name IS NOT NULL AND original_name <> '' LIMIT 5000`);
    for (const r of rows) {
      const name = decodeOriginalName(r.original_name);
      if (name && name !== r.original_name) {
        await query(`UPDATE ${table} SET original_name = ? WHERE id = ?`, [name, r.id]);
        fixed++;
      }
    }
  }
  if (fixed) console.log(`[migrate] fixed ${fixed} garbled file names`);
}

/**
 * 幂等结构迁移：每次启动检查并补齐新版本所需的列/表。
 * （db/init/*.sql 只在数据库首次初始化时执行，已有部署靠这里升级）
 */
async function columnExists(table, column) {
  const rows = await query(
    `SELECT COUNT(*) c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return rows[0].c > 0;
}

async function ensureColumn(table, column, ddl) {
  if (!(await columnExists(table, column))) {
    await query(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    console.log(`[migrate] ${table}.${column} added`);
  }
}

async function ensureIndex(table, indexName, ddl) {
  const rows = await query(
    `SELECT COUNT(*) c FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, indexName]
  );
  if (rows[0].c > 0) return;
  try {
    await query(`ALTER TABLE ${table} ${ddl}`);
    console.log(`[migrate] ${table}.${indexName} added`);
  } catch (e) {
    // 不阻断启动：历史重复数据需人工裁定后再重建索引，期间提交时查重仍然有效
    console.error(`[migrate] 无法创建索引 ${table}.${indexName}: ${e.message}（请先清理历史重复数据后重启）`);
  }
}

/**
 * 修复所有审批中的历史异常步骤，而不只修当前步骤：
 * 本人审批、审批人/角色同时为空、审批人账号失效，一律跳过；随后重新定位首个有效待办。
 * 没有有效待办时进入出纳审核（状态值沿用 finance_review），current_step 归零。
 */
async function repairApprovalSteps() {
  const applications = await query(
    "SELECT id, applicant_id, current_step, status FROM applications WHERE status = 'approving' ORDER BY id"
  );
  const result = { skipped: 0, advanced: 0, completed: 0 };
  for (const app of applications) {
    const repaired = await engine.repairApplicationSteps(app);
    result.skipped += repaired.skipped;
    result.advanced += repaired.advanced;
    result.completed += repaired.completed;
  }
  return result;
}

// 仅在首次升级到 v2.1 时保留原“出纳审核→出纳付款→财务归档”。
// 必须有完成标记：管理员以后删光资金节点是合法配置，重启不能再次补回。
async function migrateFinancialNodes() {
  await query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(100) PRIMARY KEY,
    applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  const markerName = 'configurable-financial-nodes-v1';
  const applied = await query('SELECT name FROM schema_migrations WHERE name=?', [markerName]);
  if (applied.length) return;

  const flows = await query('SELECT id FROM approval_flows ORDER BY id');
  for (const flow of flows) {
    const levels = await query('SELECT * FROM approval_flow_levels WHERE flow_id=? ORDER BY level_order', [flow.id]);
    if (levels.some(l => l.node_type && l.node_type !== 'approval')) continue;
    let order = levels.reduce((m, l) => Math.max(m, Number(l.level_order) || 0), 0);
    for (const n of [
      ['cashier_review', '出纳审核', 'cashier'],
      ['payment', '出纳付款登记', 'cashier'],
      ['archive', '财务归档', 'finance']
    ]) {
      await query(`INSERT INTO approval_flow_levels
        (flow_id, level_order, node_type, name, approver_type, approver_role)
        VALUES(?,?,?,?,'role',?)`, [flow.id, ++order, n[0], n[1], n[2]]);
    }
  }

  // 在途申请补齐后续资金节点快照，历史已完成审批级别不改写。
  const apps = await query(`SELECT a.*, u.department_id AS current_department_id
    FROM applications a JOIN users u ON u.id=a.applicant_id
    WHERE a.flow_id IS NOT NULL AND a.status IN ('approving','finance_review','approved','paid')`);
  for (const app of apps) {
    const levels = await query(`SELECT * FROM approval_flow_levels
      WHERE flow_id=? AND node_type<>'approval' ORDER BY level_order`, [app.flow_id]);
    const existing = await query('SELECT step_order FROM approval_steps WHERE application_id=?', [app.id]);
    const used = new Set(existing.map(e => Number(e.step_order)));
    for (const l of levels) {
      if (used.has(Number(l.level_order))) continue;
      let approverId = l.approver_type === 'user' ? l.approver_user_id : null;
      if (l.approver_type === 'dept_manager' && app.current_department_id) {
        const d = (await query('SELECT manager_id FROM departments WHERE id=?', [app.current_department_id]))[0];
        approverId = d?.manager_id || null;
      }
      await query(`INSERT INTO approval_steps
        (application_id, step_order, node_type, step_name, approver_id, role_required, status, comment)
        VALUES(?,?,?,?,?,?,'pending','')`,
        [app.id, l.level_order, l.node_type, l.name, approverId,
         l.approver_type === 'role' ? l.approver_role : null]);
    }
    const expected = { finance_review: 'cashier_review', approved: 'payment', paid: 'archive' }[app.status];
    if (expected) {
      const current = (await query(`SELECT step_order FROM approval_steps
        WHERE application_id=? AND node_type=? AND status='pending' ORDER BY step_order LIMIT 1`,
        [app.id, expected]))[0];
      if (current) {
        // 老版本没有资金节点快照：待付款说明审核已完成，待归档说明审核与付款均已完成。
        // 将当前环节之前的补建节点标为已通过，避免详情修复时把单据倒退到旧环节。
        if (['approved', 'paid'].includes(app.status)) {
          await query(`UPDATE approval_steps SET status='approved',
            comment=CASE WHEN comment='' THEN '历史环节迁移：升级前已完成' ELSE comment END,
            acted_at=COALESCE(acted_at,NOW())
            WHERE application_id=? AND node_type<>'approval' AND status='pending' AND step_order<?`,
            [app.id, current.step_order]);
        }
        await query('UPDATE applications SET current_step=? WHERE id=?', [current.step_order, app.id]);
      }
    }
    const snapshots = await query('SELECT node_type, approver_id, role_required FROM approval_steps WHERE application_id=?', [app.id]);
    const financeScope = await engine.detectFinanceScope(snapshots);
    if ((app.finance_scope || 'hq') !== financeScope) {
      await query('UPDATE applications SET finance_scope=? WHERE id=?', [financeScope, app.id]);
    }
  }
  await query('INSERT INTO schema_migrations(name) VALUES(?)', [markerName]);
}

async function migrate() {
  // 旧数据库 role 为 ENUM，新增出纳角色必须同步扩展，否则插入 cashier 会报 Data truncated
  await query("ALTER TABLE user_roles MODIFY COLUMN role ENUM('applicant','approver','cashier','finance','branch_finance','admin') NOT NULL");
  // 审批级别同样允许按出纳角色审批；已有数据库启动时自动扩展，避免编辑旧流程报 Data truncated
  await query("ALTER TABLE approval_flow_levels MODIFY COLUMN approver_role ENUM('approver','cashier','finance','branch_finance','admin') NULL COMMENT 'approver_type=role 时，该角色任一成员可审'");

  // 申请类型必须先于依赖 AFTER type 的字段创建，兼容更早期数据库。
  await ensureColumn('applications', 'type',
    "type VARCHAR(10) NOT NULL DEFAULT 'payment' COMMENT 'payment付款申请 expense报销申请' AFTER id");

  // 人力费用申请与普通申请分别匹配审批流
  await ensureColumn('applications', 'is_hr',
    "is_hr TINYINT NOT NULL DEFAULT 0 COMMENT '1=人力费用申请' AFTER type");
  await ensureColumn('approval_flows', 'is_hr',
    "is_hr TINYINT NOT NULL DEFAULT 0 COMMENT '1=仅匹配人力费用申请' AFTER enabled");

  await ensureColumn('approval_flow_levels', 'node_type',
    "node_type VARCHAR(20) NOT NULL DEFAULT 'approval' COMMENT 'approval/cashier_review/payment/archive' AFTER level_order");
  await ensureColumn('approval_steps', 'node_type',
    "node_type VARCHAR(20) NOT NULL DEFAULT 'approval' COMMENT '节点类型快照' AFTER step_order");
  await ensureColumn('approval_steps', 'acted_by',
    "acted_by INT NULL COMMENT '实际处理人' AFTER comment");
  await ensureColumn('applications', 'finance_scope',
    "finance_scope VARCHAR(10) NOT NULL DEFAULT 'hq' COMMENT 'hq总公司 branch分公司' AFTER is_hr");
  await ensureColumn('applications', 'branch_owner_id',
    "branch_owner_id INT NULL COMMENT '分公司财务归属人' AFTER finance_scope");

  await ensureColumn('applications', 'expense_date',
    "expense_date DATE NULL COMMENT '报销申请的业务所属日期（取自报销单）' AFTER reason");
  await ensureColumn('applications', 'declared_applicant',
    "declared_applicant VARCHAR(100) DEFAULT '' COMMENT '报销人（取自报销单，可与提交账号不同）' AFTER expense_date");
  await ensureColumn('applications', 'declared_department',
    "declared_department VARCHAR(100) DEFAULT '' COMMENT '报销所属部门（取自报销单）' AFTER declared_applicant");

  // 一条审批流可绑定多个部门；未绑定的流程作为通用金额兜底流程。
  await query(`CREATE TABLE IF NOT EXISTS approval_flow_departments (
    flow_id INT NOT NULL,
    department_id INT NOT NULL,
    PRIMARY KEY (flow_id, department_id),
    INDEX idx_flow_department (department_id, flow_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // 报销明细支持一行多 PDF 发票 + 多凭证，单行合计 20 个文件 / 50MB
  await ensureColumn('invoices', 'item_id',
    "item_id INT NULL COMMENT '所属报销明细行' AFTER application_id");
  await ensureColumn('invoices', 'file_size',
    "file_size BIGINT NOT NULL DEFAULT 0 COMMENT '文件大小（字节）' AFTER original_name");
  // 发票：提交后追加的标记
  await ensureColumn('invoices', 'added_after_submit',
    "added_after_submit TINYINT NOT NULL DEFAULT 0 COMMENT '1=提交审批后追加的发票' AFTER dup_flag");
  // 追加发票：staged=上传暂存（可编辑、不占号），pending=待财务复核，none/approved=正式发票
  await ensureColumn('invoices', 'append_reason',
    "append_reason VARCHAR(500) NOT NULL DEFAULT '' COMMENT '追加发票理由' AFTER added_after_submit");
  await ensureColumn('invoices', 'append_status',
    "append_status VARCHAR(20) NOT NULL DEFAULT 'none' COMMENT 'staged暂存 none正常 pending待复核 approved已同意' AFTER append_reason");
  await ensureColumn('invoices', 'append_requested_at',
    "append_requested_at DATETIME NULL COMMENT '追加申请时间' AFTER append_status");
  await ensureColumn('invoices', 'append_reviewed_by',
    "append_reviewed_by INT NULL COMMENT '追加复核人' AFTER append_requested_at");
  await ensureColumn('invoices', 'append_reviewed_at',
    "append_reviewed_at DATETIME NULL COMMENT '追加复核时间' AFTER append_reviewed_by");
  await ensureColumn('invoices', 'append_review_comment',
    "append_review_comment VARCHAR(500) NOT NULL DEFAULT '' COMMENT '追加复核意见/驳回原因' AFTER append_reviewed_at");
  // OCR 识别置信度：high=恒等式验证通过 medium=字段基本齐全 low=少数字段 manual=几乎未识别
  await ensureColumn('invoices', 'ocr_confidence',
    "ocr_confidence VARCHAR(10) DEFAULT NULL COMMENT 'OCR识别置信度 high/medium/low/manual' AFTER ocr_status");

  // 报销明细行
  await query(`CREATE TABLE IF NOT EXISTS expense_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    application_id INT NOT NULL,
    seq INT NOT NULL DEFAULT 0 COMMENT '序号',
    biz_date DATE NULL COMMENT '业务发生时间',
    reason VARCHAR(500) DEFAULT '' COMMENT '事由',
    qty DECIMAL(12,2) NULL COMMENT '数量',
    unit VARCHAR(20) DEFAULT '' COMMENT '单位',
    price DECIMAL(14,2) NULL COMMENT '单价',
    amount DECIMAL(14,2) NULL COMMENT '金额',
    invoiced_amount DECIMAL(14,2) NULL COMMENT '有发票金额',
    uninvoiced_amount DECIMAL(14,2) NULL COMMENT '无发票金额',
    remark VARCHAR(500) DEFAULT '' COMMENT '备注',
    invoice_id INT NULL COMMENT '关联发票（OCR识别为发票时）',
    attachment_id INT NULL COMMENT '关联普通附件（收据/图片等）',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_item_app (application_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // 明细表已确保存在后再回填历史单行发票关联，兼容从更早期数据库升级。
  await query(`UPDATE invoices i JOIN expense_items e ON e.invoice_id = i.id
               SET i.item_id = e.id WHERE i.item_id IS NULL`);

  // 通用附件（报销源 xlsx、明细行非发票附件）
  await query(`CREATE TABLE IF NOT EXISTS attachments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    application_id INT NOT NULL,
    item_id INT NULL,
    file_path VARCHAR(300) NOT NULL,
    original_name VARCHAR(300) DEFAULT '',
    kind VARCHAR(20) NOT NULL DEFAULT 'item' COMMENT 'source报销源表 item明细附件 other其他附件',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_att_app (application_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ensureColumn('attachments', 'item_id',
    "item_id INT NULL COMMENT '所属报销明细行' AFTER application_id");
  await ensureColumn('attachments', 'file_size',
    "file_size BIGINT NOT NULL DEFAULT 0 COMMENT '附件大小（字节）' AFTER original_name");
  await ensureIndex('attachments', 'idx_att_item', 'ADD INDEX idx_att_item (item_id)');
  await ensureIndex('invoices', 'idx_invoice_item', 'ADD INDEX idx_invoice_item (item_id)');

  // 财务「费用报销单」（纸质表电子化，可存档/下载/打印）
  // 财务《费用报销单》：以扫描件为底图叠选框录入，整表字段以 JSON 存档
  await query(`CREATE TABLE IF NOT EXISTS reimbursement_sheets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    form_no VARCHAR(32) NOT NULL UNIQUE,
    department VARCHAR(100) DEFAULT '',
    total_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    data JSON NULL,
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // 费用报销单作为报销申请的一部分，随申请一起保存和流转
  await query(`CREATE TABLE IF NOT EXISTS application_expense_sheets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    application_id INT NOT NULL UNIQUE,
    data JSON NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // 出纳交易流水号：一个流水号对应一次单笔或合并付款，可关联多张申请单
  await query(`CREATE TABLE IF NOT EXISTS payment_transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    transaction_no VARCHAR(100) NOT NULL UNIQUE COMMENT '银行交易流水号，全局唯一',
    total_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    application_count INT NOT NULL DEFAULT 0,
    method VARCHAR(50) DEFAULT '银行转账',
    paid_at DATETIME NOT NULL,
    operator_id INT NOT NULL,
    remark VARCHAR(500) DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_payment_transaction_time (paid_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ensureColumn('payments', 'transaction_id',
    "transaction_id INT NULL COMMENT '关联出纳交易流水批次' AFTER transaction_no");

  // 历史非空流水号纳入唯一查重；重复历史号合并为一个批次记录，不改动原付款数据
  await query(`INSERT IGNORE INTO payment_transactions
      (transaction_no, total_amount, application_count, method, paid_at, operator_id, remark)
    SELECT p.transaction_no, SUM(p.amount), COUNT(*), MAX(p.method), MIN(p.paid_at), MIN(p.operator_id), '历史付款流水迁移'
    FROM payments p WHERE p.transaction_no IS NOT NULL AND p.transaction_no <> ''
    GROUP BY p.transaction_no`);
  await query(`UPDATE payments p JOIN payment_transactions t ON t.transaction_no = p.transaction_no
    SET p.transaction_id = t.id WHERE p.transaction_id IS NULL AND p.transaction_no <> ''`);

  // ===== 安全加固 sec-v1：会话吊销、首次改密、发票唯一占用 =====
  await ensureColumn('users', 'token_version',
    "token_version INT NOT NULL DEFAULT 0 COMMENT '会话版本：改密/停用/角色变更后递增，旧 token 立即失效'");
  await ensureColumn('users', 'must_change_password',
    "must_change_password TINYINT NOT NULL DEFAULT 0 COMMENT '1=首次登录必须修改密码'");
  await ensureColumn('invoices', 'dedup_key',
    "dedup_key VARCHAR(40) NULL COMMENT '发票号码唯一占用键；空号或已释放（驳回/撤回）为 NULL'");

  // 回填占用关系：仅有效申请占用发票号，重复的历史号码不占用（由提交时查重继续拦截并需人工裁定）
  await query('UPDATE invoices SET dedup_key = NULL');
  const dupNos = await query(
    "SELECT invoice_no FROM invoices WHERE invoice_no <> '' AND append_status<>'staged' GROUP BY invoice_no HAVING COUNT(*) > 1"
  );
  if (dupNos.length) {
    console.warn(`[migrate] 发现 ${dupNos.length} 个历史重复发票号码，dedup_key 置空，请人工核查`);
  }
  const occupyParams = [];
  let occupySql = `UPDATE invoices i JOIN applications a ON a.id = i.application_id
    SET i.dedup_key = i.invoice_no
    WHERE i.invoice_no <> '' AND i.append_status<>'staged' AND a.status NOT IN ('rejected','cancelled')`;
  if (dupNos.length) {
    occupySql += ' AND i.invoice_no NOT IN (?)';
    occupyParams.push(dupNos.map(d => d.invoice_no));
  }
  await query(occupySql, occupyParams);
  await ensureIndex('invoices', 'uk_invoice_dedup', 'ADD UNIQUE KEY uk_invoice_dedup (dedup_key)');
  await ensureIndex('approval_steps', 'uk_step_order', 'ADD UNIQUE KEY uk_step_order (application_id, step_order)');

  await migrateFinancialNodes();

  await fixLegacyFileNames();

  const approvalRepair = await repairApprovalSteps();
  if (approvalRepair.skipped || approvalRepair.advanced || approvalRepair.completed) {
    console.log(`[migrate] approval repair: ${JSON.stringify(approvalRepair)}`);
  }
  console.log('[migrate] approval self-skip runtime guard: self-skip-runtime-v3');
  console.log('[migrate] flow matching: department-amount-v1');
  console.log('[migrate] payment sheet: payment-sheet-png-v2');
  console.log('[migrate] security hardening: sec-v1');

  console.log('[migrate] configurable workflow: unified-finance-nodes-v1');
  console.log('[migrate] done');
}
module.exports = { migrate, repairApprovalSteps };
