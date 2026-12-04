# Expense System

### 企业付款申请与发票报销管理系统

一套可以直接部署到公司服务器的轻量化财务协同系统：从员工填单、发票识别与查重，到部门审批、出纳付款、财务归档和自动备份，形成完整闭环。

PC 与手机共用一套响应式 Web 界面，支持 PWA 添加到主屏幕；前后端、数据库和备份任务通过 Docker Compose 一键启动，业务数据独立持久化。

<p>
  <img alt="Version" src="https://img.shields.io/badge/Version-2.1.0-blue">
  <img alt="Vue 3" src="https://img.shields.io/badge/Vue-3-42b883?logo=vuedotjs&logoColor=white">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-Express-339933?logo=nodedotjs&logoColor=white">
  <img alt="MySQL" src="https://img.shields.io/badge/MySQL-8.4-4479A1?logo=mysql&logoColor=white">
  <img alt="Docker Compose" src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white">
  <img alt="PWA" src="https://img.shields.io/badge/PWA-Ready-5A0FC8">
  <img alt="License MIT" src="https://img.shields.io/badge/License-MIT-2ea44f">
</p>

**当前版本：v2.1.0** · [查看完整更新记录](CHANGELOG.md)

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
| 付款申请 | 在线填写图片版《付款申请书》，包含收款单位、账号、开户行、付款原因、附件张数及签字栏；“制单”必填 |
| 报销申请 | 上传 `.xlsx` / `.xls` 自动解析多行明细，明细可编辑；每行分别管理多份 PDF 发票和多份凭证 |
| 随单费用报销单 | 扫描底图选框录入，8 行用途，合计和逐位大写金额自动计算；“报销人/领款人”必填 |
| 日期与大写 | 单据日期自动填当天且不可修改；金额统一保留两位小数，大写金额有效数字前以 `⊗` 封口 |
| 发票附件 | 付款申请支持图片、PDF、OFD；报销明细发票仅接受 PDF，有发票金额必须上传发票 |
| 其他附件与凭证 | 付款申请支持其他附件，同一申请合计不超过 20MB；报销凭证不限格式。有发票/无发票金额分别强制对应附件，每行发票与凭证合计最多 20 个、50MB |
| 草稿与驳回 | 自动保存草稿，支持编辑、提交、撤回、删除草稿及修改驳回单 |
| 追加发票 | 提交后追加必须填写理由；审批中随原流程，付款或归档后进入财务复核 |

### 审批与财务协同

```text
草稿 → 人力/普通 + 部门 + 金额匹配审批流 → 多级审批
     → 可配置的审核节点 → 可配置的付款节点 → 可配置的归档节点
```

- **人力费用严格分流**：付款申请可标记“人力费用”，只匹配同样标记的审批流，普通申请不会进入人力流程。
- **部门 + 金额双维度路由**：部门专属流程优先，未绑定部门的流程作为通用兜底。
- **区间冲突防护**：同一部门、同一费用类型的启用流程金额区间不能重叠，避免路由不确定。
- **禁止自审**：本人审批优先使用有效替代人；无法替代时跳过本级并进入下一有效步骤，不产生空审批待办。
- **资金节点可配置**：出纳审核、付款登记、财务归档可增删、调整顺序并指定人员或角色；流程也允许不配置资金节点。
- **总公司工作台**：出纳处理待审核、待付款，保留单笔/合并付款及唯一交易流水号；财务处理已付款归档。
- **分公司财务工作台**：提供待审核、待付款、已付款待归档和已归档四个页签；付款无需流水号，可填写付款意见并显示在进度中。
- **财务数据隔离**：总公司与分公司互不可见；角色级未认领分公司单据仅同部门财务可见，跨部门处理须明确指定人员，认领后仅本人可继续处理。
- **待办提醒**：待审批、总公司资金节点和分公司财务菜单及页签显示红点计数。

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

- 申请人、审批人、出纳、财务、分公司财务、管理员多角色，可组合分配。
- 用户、部门、审批流程和操作日志管理；分公司财务账号必须设置所属部门，用于限定角色级未认领单据范围。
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

首次启动只创建管理员账号（不播种演示数据）：

| 账号 | 初始密码 | 角色 |
| --- | --- | --- |
| `admin` | `.env` 的 `ADMIN_PASSWORD`；留空则**随机生成并只在首次启动日志打印一次**：`docker compose logs backend | grep '初始密码'` | 管理员、审批、出纳、财务、申请人 |

首次登录后系统会强制要求修改密码（修改后所有旧登录态立即失效）。

需要演示数据时，在 `.env` 设置 `SEED_DEMO_USERS=1` 后清空数据库重新初始化，会额外创建
`boss`（审批）/`finance`（财务）/`cashier`（出纳）/`demo`（申请人）与一条演示审批流，
密码随机生成并同样只在启动日志打印一次。

> **安全提醒：系统不再提供任何公开默认密码。如果看到公开文档或旧版本截图中出现 `Admin@123` 等密码，那是旧版本行为，请勿在新部署中沿用。**

### 升级现有部署

升级到 v2.1.0 前，先完整备份数据库与附件并确认备份可校验，再按[部署文档的 v2.1.0 升级步骤](docs/DEPLOYMENT.md#10-升级到-v210)操作。核心启动命令为：

```bash
cd expense-system
# 首次从旧版本升级前，必须先在 .env 中设置强随机 JWT_SECRET：
#   openssl rand -hex 32  （Linux/Mac）
docker compose up -d --build
```

升级必须保留 `.env`、`data/` 和 `secrets/`。后端启动时自动执行数据库及在途流程迁移；不要删除 `data/mysql`，也不要使用 `docker compose down -v`。升级后需完成真实数据库及浏览器验收，不能仅以容器启动成功作为业务验收通过。

若需要回滚，应成对恢复旧代码与升级前数据库备份，不能只用旧代码连接已迁移数据库。

## 配置说明

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `MYSQL_ROOT_PASSWORD` | 无安全默认值 | MySQL root 密码，生产必须修改 |
| `MYSQL_DATABASE` | `expense_db` | 数据库名 |
| `MYSQL_USER` / `MYSQL_PASSWORD` | `expense` / 示例密码 | 业务数据库账号 |
| `JWT_SECRET` | **必填，无默认值** | 登录令牌密钥；缺失/过短/使用示例值时后端拒绝启动。生成：`openssl rand -hex 32` |
| `JWT_EXPIRES_IN` | `12h` | 登录令牌有效期 |
| `FILE_TICKET_EXPIRES_IN` | `5m` | 文件下载票据有效期（正式 token 不再出现在 URL 中） |
| `ADMIN_PASSWORD` | 空 | 首次创建 admin 的密码；留空则随机生成并只在启动日志打印一次 |
| `SEED_DEMO_USERS` | `0` | `1` 时创建演示账号与演示审批流（生产保持 0） |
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
- 总额优先读取 `G15`，并兼容 `G15:H15` 合并单元格中值落在 `H15` 的情况。
- 系统计算明细“单价 × 数量”的合计并与申报总额核对；不一致时采用单价合计。单价合计不可用而 `G15` 为 0 或空时，回退到明细金额合计，避免总额为 0。
- 上传后明细可增删改，金额自动汇总；重新上传 Excel 会替换旧明细及其附件。
- 每行“发票”和“凭证”均可多选上传，合计最多 20 个文件、50MB；发票仅 PDF，凭证不限格式。
- 有发票金额大于 0 时必须上传发票，无发票金额大于 0 时必须上传凭证；两类金额均为 0 时至少上传一种附件，缺少附件会提示具体行号。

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
