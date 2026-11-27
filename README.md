# Expense System

### 企业付款申请与发票报销管理系统

一套可以直接部署到公司服务器的轻量化财务协同系统：从员工填单、发票识别与查重，到部门审批、出纳付款、财务归档和自动备份，形成完整闭环。

PC 与手机共用一套响应式 Web 界面，支持 PWA 添加到主屏幕；前后端、数据库和备份任务通过 Docker Compose 一键启动，业务数据独立持久化。

<p>
  <img alt="Vue 3" src="https://img.shields.io/badge/Vue-3-42b883?logo=vuedotjs&logoColor=white">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-Express-339933?logo=nodedotjs&logoColor=white">
  <img alt="MySQL" src="https://img.shields.io/badge/MySQL-8.4-4479A1?logo=mysql&logoColor=white">
  <img alt="Docker Compose" src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white">
  <img alt="PWA" src="https://img.shields.io/badge/PWA-Ready-5A0FC8">
  <img alt="License MIT" src="https://img.shields.io/badge/License-MIT-2ea44f">
</p>

## 为什么选择这套系统

- **不是简单的报销列表**：覆盖申请、审批、付款、归档、附件和备份的完整业务链路。
- **纸质单据在线化**：付款申请书、费用报销单采用扫描底图 + 选框录入，保留熟悉的财务单据样式。
- **按部门，也按金额**：一条流程可绑定多个部门，同一部门可配置多条不同金额区间的审批流程。
- **发票风险前置拦截**：上传时立即查重，提交时再次兜底；支持 PDF/OFD 本地字段提取。
- **付款责任清晰**：审批与出纳分离，付款流水号全局唯一，支持单笔及合并付款。
- **数据真正掌握在自己手里**：MySQL、附件和备份均保存在宿主机，支持完整性校验和 NAS 同步。
- **无需复杂基础设施**：一台安装 Docker 的 Linux 服务器即可运行。

## 核心功能

### 员工申请

| 功能 | 说明 |
| --- | --- |
| 付款申请 | 在线填写图片版《付款申请书》，包含收款单位、账号、开户行、付款原因、附件张数及签字栏 |
| 报销申请 | 上传 `.xlsx` / `.xls` 自动解析多行明细，明细可编辑，每行必须附发票或凭证 |
| 随单费用报销单 | 扫描底图选框录入，8 行用途，合计和逐位大写金额自动计算 |
| 日期与大写 | 单据日期自动填当天且不可修改；例如 `120685.50` 自动显示为 `壹贰零陆捌伍伍零` |
| 发票附件 | 支持图片、PDF、OFD；付款申请中发票可选，报销明细按规则必传 |
| 其他附件 | 付款申请支持不限类型的其他附件，同一申请合计不超过 20MB，不做 OCR |
| 草稿与驳回 | 自动保存草稿，支持编辑、提交、撤回、删除草稿及修改驳回单 |
| 追加发票 | 提交后追加必须填写理由；审批中随原流程，付款或归档后进入财务复核 |

### 审批与财务协同

```text
草稿 → 部门 + 金额匹配审批流 → 多级审批 → 出纳审核
     → 待付款 → 出纳付款 → 财务待归档 → 已归档
```

- **部门 + 金额双维度路由**：部门专属流程优先，未绑定部门的流程作为通用兜底。
- **区间冲突防护**：同一部门的启用流程金额区间不能重叠，避免路由不确定。
- **禁止自审**：本人审批优先使用有效替代人；无法替代时跳过本级并进入下一有效步骤，不产生空审批待办。
- **出纳工作台**：待审核、待付款分开管理；单笔或合并付款均需唯一交易流水号，整批事务提交。
- **财务工作台**：接收已付款申请并归档；归档列表支持申请时间、日期区间、标题和申请人组合搜索，以及 20/50/100 条分页。
- **待办提醒**：待审批、出纳、财务菜单和页签显示红点计数。

### 发票与附件

- 本地提取 PDF/OFD 发票号码、开票日期、购买方、销售方和价税合计。
- 兼容“字段名与值相邻”及“字段名与值分离”的常见数电票文本版式，不按省份写死规则。
- 图片发票可对接外部 OCR HTTP 服务；识别不全时允许人工修正。
- 上传时同时检查当前申请与历史申请，同号发票立即拒绝并清理新文件。
- 提交时再次进行申请内部及跨申请查重。
- 申请详情一键打包：ZIP 分为 `发票/` 与 `费用报销单/` 或 `付款申请书/`。
- 发票保留原始中文文件名；随单单据导出为填写完成的 2 倍分辨率 PNG。
- 费用报销单和付款申请书支持 A4 横向单页打印。

### 管理与运维

- 申请人、审批人、出纳、财务、管理员多角色，可组合分配。
- 用户、部门、审批流程和操作日志管理。
- 30 分钟无操作自动退出，跨标签页共享活动时间。
- MySQL、上传附件、备份文件独立持久化，容器重建不丢数据。
- 数据库与附件独立定时备份，提供手动备份、SHA256 校验、保留策略、恢复脚本和 NAS/rsync 同步。
- 备份页面展示实际文件、大小、校验结果、失败原因、调度心跳和容器日志。

## 系统架构

```mermaid
flowchart LR
    U[PC / 手机浏览器 / PWA] --> F[Vue 3 + Vite + Nginx]
    F -->|REST API| B[Node.js + Express]
    B --> M[(MySQL 8.4)]
    B --> A[(附件持久化)]
    K[Backup 容器] --> M
    K --> A
    K --> Z[(本地备份 / NAS)]
```

| 容器 | 职责 |
| --- | --- |
| `frontend` | Vue 3 响应式界面、PWA、Nginx 静态托管与 API 反向代理 |
| `backend` | Express API、权限、审批引擎、OCR、附件、PNG 单据与 ZIP 导出 |
| `mysql` | 业务数据、审批步骤、流水、配置及审计记录 |
| `backup` | 定时/手动备份、校验、保留策略、状态监控与 NAS 同步 |

## 快速部署

### 环境要求

- Linux 服务器
- Docker Engine 20.10+
- Docker Compose v2
- 建议至少 2 核 CPU、4GB 内存和足够的附件/备份磁盘空间

### 一键启动

```bash
git clone https://github.com/Z-Leoco/expense-system.git
cd expense-system
cp .env.example .env
```

编辑 `.env`，**务必修改数据库密码和 JWT 密钥**：

```bash
# 生成随机 JWT 密钥
openssl rand -hex 48
```

然后启动：

```bash
docker compose up -d --build
docker compose ps
```

访问：

```text
http://服务器IP:8080
```

端口可通过 `.env` 中的 `WEB_PORT` 修改。公网部署时，请通过 HTTPS 反向代理访问，不要直接暴露 MySQL 端口。

### 首次登录

首次启动会创建以下演示账号：

| 账号 | 初始密码 | 角色 |
| --- | --- | --- |
| `admin` | `.env` 的 `ADMIN_PASSWORD`，默认 `Admin@123` | 管理员、审批、出纳、财务、申请人 |
| `boss` | `Boss@123` | 审批人、申请人 |
| `finance` | `Finance@123` | 财务、申请人 |
| `cashier` | `Cashier@123` | 出纳、申请人 |
| `demo` | `Demo@123` | 申请人 |

> **安全提醒：演示账号只用于首次验收。正式使用前必须修改所有密码，并删除或停用不需要的演示账号。不要将使用默认密码的系统直接暴露到公网。**

### 升级现有部署

```bash
cd expense-system
git pull
docker compose up -d --build
```

升级会保留 `.env` 和 `data/`。不要删除 `data/mysql`，也不要使用 `docker compose down -v`。

## 配置说明

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `MYSQL_ROOT_PASSWORD` | 无安全默认值 | MySQL root 密码，生产必须修改 |
| `MYSQL_DATABASE` | `expense_db` | 数据库名 |
| `MYSQL_USER` / `MYSQL_PASSWORD` | `expense` / 示例密码 | 业务数据库账号 |
| `JWT_SECRET` | 示例值 | 登录令牌密钥，生产必须替换为长随机串 |
| `JWT_EXPIRES_IN` | `12h` | 登录令牌有效期 |
| `ADMIN_PASSWORD` | `Admin@123` | 首次创建 admin 的密码，仅首次生效 |
| `WEB_PORT` | `8080` | Web 对外端口 |
| `MAX_UPLOAD_MB` | `50` | 单文件上传限制 |
| `DATA_ROOT` | `./data` | 宿主机持久化目录 |
| `RETENTION_DAYS` | `30` | 备份保留天数 |
| `DB_BACKUP_TIME` | `0 2` | 数据库备份时间，格式为“分 时” |
| `FILE_BACKUP_TIME` | `40 2` | 附件备份时间，格式为“分 时” |
| `OCR_PROVIDER` | `none` | `none` 使用本地 PDF/OFD 提取；`http` 启用外部 OCR |
| `OCR_API_URL` / `OCR_API_KEY` | 空 | 外部 OCR 接口与密钥 |
| `NAS_TARGET` | 空 | 可选 NAS/rsync 目标 |

完整示例见 [`.env.example`](.env.example)。

## 报销 Excel 模板约定

- `A1`：报销主题，作为申请标题。
- `C2`：所属部门；`E2`：报销人；`I2`：报销时间。
- **A5 起为明细行**，序号列有值即视为业务行。
- 明细列依次包括：序号、业务发生时间、事由、数量、单位、单价、金额、专票、普票、有收据、无收据、备注。
- 上传后明细可增删改，金额自动汇总。
- 每行必须上传发票或凭证，缺少附件时提交会提示具体行号。

## 备份与恢复

手动执行完整备份：

```bash
./scripts/backup-now.sh all
ls -lh data/backups
```

确认存在非空的 `db-*.sql.gz` 和 `files-*.tar.gz`，而不仅是 JSON 清单。

恢复与校验：

```bash
./scripts/restore-db.sh data/backups/db-YYYYMMDD-HHMMSS.sql.gz
./scripts/restore-files.sh data/backups/files-YYYYMMDD-HHMMSS.tar.gz
./scripts/verify-backups.sh
```

> 恢复会覆盖现有业务数据，执行前请阅读脚本和部署文档，并额外保留一份离线副本。

## 项目结构

```text
expense-system/
├── docker-compose.yml
├── .env.example
├── backend/                 # Express API、审批、OCR、PNG/ZIP 生成
├── frontend/                # Vue 3、Vite、PWA、Nginx
├── backup/                  # 备份调度、校验、保留和 NAS 同步
├── db/init/                 # 数据库初始化脚本
├── scripts/                 # 手动备份、恢复和校验脚本
├── docs/                    # 部署与验收文档
└── data/                    # 运行时生成，已被 Git 忽略
    ├── mysql/
    ├── uploads/
    └── backups/
```

## 本地开发

后端：

```bash
cd backend
npm install
npm run dev
```

前端：

```bash
cd frontend
npm install
npm run dev
```

生产构建检查：

```bash
cd frontend
npm run build
```

默认部署通过 Docker Compose 运行，本地开发时需要同步准备 MySQL 及对应环境变量。

## 文档

- [部署与运维手册](docs/DEPLOYMENT.md)
- [功能验收与回归测试](docs/TESTING.md)

## 参与贡献

欢迎通过 Issue 提交 bug、实际使用反馈和功能建议，也欢迎 Pull Request 改进发票版式兼容、审批体验、测试覆盖和部署文档。

提交 PR 前请至少完成：

1. 后端修改文件执行 `node --check`；
2. 前端执行 `npm run build`；
3. 涉及业务流程时按 `docs/TESTING.md` 做对应回归；
4. 不提交 `.env`、`data/`、真实发票、业务数据、密钥或备份文件。

## 开源许可

本项目采用 [MIT License](LICENSE)，允许个人和企业免费使用、修改、分发及商用。请在分发时保留原始版权与许可声明。

## 数据与安全边界

- 本项目适合部署在企业内网或受控服务器中；公网使用请配置 HTTPS、访问控制和可靠备份。
- PDF/OFD 文本提取不等于全覆盖 OCR，扫描件和图片发票需要外部 OCR 服务。
- 发票查重依赖识别出的发票号码，识别为空或识别错误时应人工核对。
- 上线前请修改默认密码，并定期执行恢复演练，而不仅是确认“备份任务运行过”。

---

如果这个项目帮助到了你，欢迎 **Star**、分享给需要的人，或通过 Issue 告诉我们你的使用场景。
