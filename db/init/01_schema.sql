-- ============================================================
-- 付款申请与发票报销管理系统 - 数据库初始化脚本
-- 仅创建表结构；初始账号/演示数据由后端首次启动时自动播种
-- ============================================================

CREATE TABLE IF NOT EXISTS departments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  parent_id INT NULL,
  manager_id INT NULL COMMENT '部门负责人（用于审批人解析与自审跳过时的上级转交）',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_dept_parent (parent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  name VARCHAR(50) NOT NULL,
  email VARCHAR(100) DEFAULT '',
  phone VARCHAR(30) DEFAULT '',
  department_id INT NULL,
  status TINYINT NOT NULL DEFAULT 1 COMMENT '1启用 0停用',
  token_version INT NOT NULL DEFAULT 0 COMMENT '会话版本：改密/停用/角色变更后递增，旧 token 立即失效',
  must_change_password TINYINT NOT NULL DEFAULT 0 COMMENT '1=首次登录必须修改密码',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_user_dept (department_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 多角色：同一用户可同时拥有 applicant/approver/finance/admin 多个角色
CREATE TABLE IF NOT EXISTS user_roles (
  user_id INT NOT NULL,
  role ENUM('applicant','approver','cashier','finance','branch_finance','admin') NOT NULL,
  PRIMARY KEY (user_id, role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS approval_flows (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  min_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  max_amount DECIMAL(14,2) NULL COMMENT 'NULL 表示不封顶',
  fallback_approver_id INT NULL COMMENT '无法解析审批人时的兜底审批人',
  enabled TINYINT NOT NULL DEFAULT 1,
  is_hr TINYINT NOT NULL DEFAULT 0 COMMENT '1=仅匹配人力费用申请，0=仅匹配普通申请',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS approval_flow_levels (
  id INT AUTO_INCREMENT PRIMARY KEY,
  flow_id INT NOT NULL,
  level_order INT NOT NULL,
  node_type VARCHAR(20) NOT NULL DEFAULT 'approval' COMMENT 'approval普通审批 cashier_review出纳审核 payment付款登记 archive财务归档',
  name VARCHAR(100) DEFAULT '',
  approver_type ENUM('user','role','dept_manager') NOT NULL,
  approver_user_id INT NULL COMMENT 'approver_type=user 时指定',
  approver_role ENUM('approver','cashier','finance','branch_finance','admin') NULL COMMENT 'approver_type=role 时，该角色任一成员可审',
  substitute_user_id INT NULL COMMENT '审批人为申请人本人时的指定替代审批人',
  INDEX idx_level_flow (flow_id, level_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 审批流适用部门（多对多）；无记录的流程为通用金额兜底流程
CREATE TABLE IF NOT EXISTS approval_flow_departments (
  flow_id INT NOT NULL,
  department_id INT NOT NULL,
  PRIMARY KEY (flow_id, department_id),
  INDEX idx_flow_department (department_id, flow_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS applications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  type VARCHAR(10) NOT NULL DEFAULT 'payment' COMMENT 'payment付款申请 expense报销申请',
  is_hr TINYINT NOT NULL DEFAULT 0 COMMENT '1=人力费用申请，走人力费用专属审批流',
  finance_scope VARCHAR(10) NOT NULL DEFAULT 'hq' COMMENT 'hq总公司流程 branch分公司财务流程',
  branch_owner_id INT NULL COMMENT '分公司财务首次处理后认领，后续仅本人可见；未认领按部门隔离',
  app_no VARCHAR(32) NOT NULL UNIQUE,
  applicant_id INT NOT NULL,
  department_id INT NULL,
  flow_id INT NULL,
  title VARCHAR(200) NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  reason TEXT,
  expense_date DATE NULL COMMENT '报销申请业务所属日期',
  declared_applicant VARCHAR(100) DEFAULT '' COMMENT '报销人（取自报销单）',
  declared_department VARCHAR(100) DEFAULT '' COMMENT '报销所属部门（取自报销单）',
  payee_name VARCHAR(200) NOT NULL DEFAULT '' COMMENT '收款单位（报销申请为空）',
  payee_bank VARCHAR(200) DEFAULT '',
  payee_account VARCHAR(100) DEFAULT '',
  status ENUM('draft','approving','rejected','finance_review','approved','paid','archived','cancelled') NOT NULL DEFAULT 'draft',
  current_step INT NOT NULL DEFAULT 0,
  finance_comment VARCHAR(500) DEFAULT '',
  submitted_at DATETIME NULL,
  finished_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_app_applicant (applicant_id, status),
  INDEX idx_app_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS approval_steps (
  id INT AUTO_INCREMENT PRIMARY KEY,
  application_id INT NOT NULL,
  step_order INT NOT NULL,
  node_type VARCHAR(20) NOT NULL DEFAULT 'approval' COMMENT '节点类型快照',
  step_name VARCHAR(100) DEFAULT '',
  approver_id INT NULL COMMENT '实际审批人；role 级审批时为 NULL',
  original_approver_id INT NULL COMMENT '因自审跳过被转交时记录原审批人',
  role_required VARCHAR(20) NULL COMMENT '角色级审批所需角色',
  status ENUM('pending','approved','rejected','skipped') NOT NULL DEFAULT 'pending',
  comment VARCHAR(500) DEFAULT '',
  acted_by INT NULL COMMENT '实际处理人',
  acted_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_step_order (application_id, step_order),
  INDEX idx_step_approver (approver_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS invoices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  application_id INT NOT NULL,
  item_id INT NULL COMMENT '报销明细行；一张发票属于一行，支持一行多发票',
  invoice_no VARCHAR(40) NOT NULL DEFAULT '' COMMENT '发票号码',
  invoice_date DATE NULL,
  seller VARCHAR(200) DEFAULT '' COMMENT '销售方',
  buyer VARCHAR(200) DEFAULT '',
  amount DECIMAL(14,2) NULL COMMENT '价税合计',
  tax_amount DECIMAL(14,2) NULL,
  file_path VARCHAR(300) NOT NULL,
  original_name VARCHAR(300) DEFAULT '',
  file_size BIGINT NOT NULL DEFAULT 0 COMMENT '文件大小（字节）',
  file_type VARCHAR(20) DEFAULT '',
  ocr_status ENUM('success','partial','manual','failed') NOT NULL DEFAULT 'manual',
  ocr_confidence VARCHAR(10) DEFAULT NULL COMMENT 'OCR识别置信度 high/medium/low/manual',
  ocr_raw MEDIUMTEXT,
  dup_flag TINYINT NOT NULL DEFAULT 0 COMMENT '1=与其他有效申请中的发票重复',
  added_after_submit TINYINT NOT NULL DEFAULT 0 COMMENT '1=提交审批后追加的发票',
  append_reason VARCHAR(500) NOT NULL DEFAULT '' COMMENT '追加发票理由',
  append_status VARCHAR(20) NOT NULL DEFAULT 'none' COMMENT 'staged上传暂存 none正常 pending待财务复核 approved已同意',
  append_requested_at DATETIME NULL COMMENT '追加申请时间',
  append_reviewed_by INT NULL COMMENT '追加复核人',
  append_reviewed_at DATETIME NULL COMMENT '追加复核时间',
  append_review_comment VARCHAR(500) NOT NULL DEFAULT '' COMMENT '追加复核意见/驳回原因',
  print_count INT NOT NULL DEFAULT 0,
  last_printed_at DATETIME NULL,
  dedup_key VARCHAR(40) NULL COMMENT '发票号码唯一占用键；空号或已释放（驳回/撤回）为 NULL',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_invoice_dedup (dedup_key),
  INDEX idx_invoice_no (invoice_no),
  INDEX idx_invoice_app (application_id),
  INDEX idx_invoice_item (item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 报销申请明细行
CREATE TABLE IF NOT EXISTS expense_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  application_id INT NOT NULL,
  seq INT NOT NULL DEFAULT 0 COMMENT '序号',
  biz_date DATE NULL COMMENT '业务发生时间',
  reason VARCHAR(500) DEFAULT '' COMMENT '事由',
  qty DECIMAL(12,2) NULL COMMENT '数量',
  unit VARCHAR(20) DEFAULT '',
  price DECIMAL(14,2) NULL COMMENT '单价',
  amount DECIMAL(14,2) NULL COMMENT '金额',
  invoiced_amount DECIMAL(14,2) NULL COMMENT '有发票金额',
  uninvoiced_amount DECIMAL(14,2) NULL COMMENT '无发票金额',
  remark VARCHAR(500) DEFAULT '',
  invoice_id INT NULL COMMENT '关联发票（识别为发票时）',
  attachment_id INT NULL COMMENT '关联普通附件（收据/图片等）',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_item_app (application_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 通用附件（报销源 xlsx、明细行非发票附件）
CREATE TABLE IF NOT EXISTS attachments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  application_id INT NOT NULL,
  item_id INT NULL,
  file_path VARCHAR(300) NOT NULL,
  original_name VARCHAR(300) DEFAULT '',
  file_size BIGINT NOT NULL DEFAULT 0 COMMENT '附件大小（字节）',
  kind VARCHAR(20) NOT NULL DEFAULT 'item' COMMENT 'source报销源表 item明细附件 other其他附件',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_att_app (application_id),
  INDEX idx_att_item (item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  application_id INT NOT NULL UNIQUE,
  amount DECIMAL(14,2) NOT NULL,
  method VARCHAR(50) DEFAULT '银行转账',
  transaction_no VARCHAR(100) DEFAULT '',
  transaction_id INT NULL COMMENT '关联出纳交易流水批次',
  paid_at DATETIME NOT NULL,
  voucher_path VARCHAR(300) DEFAULT '',
  operator_id INT NOT NULL,
  remark VARCHAR(500) DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NULL,
  user_name VARCHAR(50) DEFAULT '',
  action VARCHAR(50) NOT NULL,
  entity_type VARCHAR(50) DEFAULT '',
  entity_id VARCHAR(50) DEFAULT '',
  detail TEXT,
  ip VARCHAR(60) DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_time (created_at),
  INDEX idx_audit_entity (entity_type, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seq_counters (
  name VARCHAR(64) PRIMARY KEY,
  value BIGINT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 财务「费用报销单」（纸质表电子化，可存档 / 下载 Excel / A4 打印）
CREATE TABLE IF NOT EXISTS reimbursement_sheets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  form_no VARCHAR(32) NOT NULL UNIQUE COMMENT '单据编号 FXD...',
  department VARCHAR(100) DEFAULT '' COMMENT '报销部门（冗余，便于检索）',
  total_amount DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT '金额合计（冗余，便于检索）',
  data JSON NULL COMMENT '表单全部字段：部门/年月日/页数/5行用途金额/大写/借款/余款/备注/审核审批/签字',
  created_by INT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 报销申请随单费用报销单（图片底图选框内容）
CREATE TABLE IF NOT EXISTS application_expense_sheets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  application_id INT NOT NULL UNIQUE,
  data JSON NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 出纳交易流水批次：单笔或合并付款共用一个全局唯一流水号
CREATE TABLE IF NOT EXISTS payment_transactions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  transaction_no VARCHAR(100) NOT NULL UNIQUE,
  total_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  application_count INT NOT NULL DEFAULT 0,
  method VARCHAR(50) DEFAULT '银行转账',
  paid_at DATETIME NOT NULL,
  operator_id INT NOT NULL,
  remark VARCHAR(500) DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_payment_transaction_time (paid_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 一次性数据迁移标记，防止重启时重复补建管理员已删除的资金节点
CREATE TABLE IF NOT EXISTS schema_migrations (
  name VARCHAR(100) PRIMARY KEY,
  applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
