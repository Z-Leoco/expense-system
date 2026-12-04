# 部署文档

## 1. 服务器要求

- Docker 24+ 与 Docker Compose v2（`docker compose version` 可查询）
- 2C4G 以上内存，磁盘空间视发票附件体量而定
- 内网服务器即可；如需 HTTPS，请在最外层加反向代理（Nginx/Traefik）

## 2. 部署步骤

```bash
# 1. 获取代码
unzip expense-system.zip && cd expense-system

# 2. 配置环境变量
cp .env.example .env
vim .env   # 必须修改：MYSQL_ROOT_PASSWORD / MYSQL_PASSWORD / JWT_SECRET

# 3. 启动
docker compose up -d --build

# 4. 验证
docker compose ps                 # 4 个容器均为 healthy/running
curl http://localhost:8080/api/health   # {"ok":true,...}
```

## 3. 数据持久化说明（重要）

所有业务数据都在宿主机 `./data/` 目录（可用 `DATA_ROOT` 改路径），**容器删除、损坏、重建、升级均不影响数据**：

| 数据 | 宿主机目录 | 挂载到 |
| --- | --- | --- |
| MySQL 数据文件 | `./data/mysql` | mysql 容器 `/var/lib/mysql` |
| 发票原始文件 | `./data/uploads` | backend 容器 `/app/uploads`、backup 容器 `/uploads`(只读) |
| 备份产物 | `./data/backups` | backup 容器 `/backup`、backend 容器 `/backup` |

升级系统只需：`docker compose pull || docker compose up -d --build`，数据目录保持不变。

## 4. NAS / 异地同步

防止单台服务器故障导致数据全失，建议配置第二存储：

```env
# 方式一：rsync over SSH（NAS 需开启 rsync/SSH 服务）
NAS_TARGET=backup@192.168.1.10:/volume1/expense-backup
NAS_SSH_KEY=/run/secrets/nas_key   # 或通过 volume 挂载密钥到 backup 容器

# 方式二：NAS 的 NFS/SMB 已挂载到宿主机，把挂载点再挂进 backup 容器，
# 然后将 NAS_TARGET 写为容器内路径，例如 /mnt/nas-backup
```

每次备份完成后会自动 `rsync -az` 同步归档与校验文件到 NAS_TARGET。

## 5. 备份策略调整

```env
DB_BACKUP_TIME=0 2        # cron "分 时"，每天 02:00 备份数据库
FILE_BACKUP_TIME=40 2     # 每天 02:40 备份附件
RETENTION_DAYS=30         # 本地保留 30 天
```

修改后 `docker compose up -d` 生效。Web 端管理员「备份与恢复」页可随时手动触发。

## 6. OCR 对接

| 文件类型 | 默认可用性 |
| --- | --- |
| PDF 电子发票 | 内置本地解析，开箱可用 |
| OFD 电子发票 | 内置本地解析（解压 XML 提取），开箱可用 |
| 图片发票 | 需配置外部 OCR：`OCR_PROVIDER=http`、`OCR_API_URL`、`OCR_API_KEY` |

外部 OCR 接口约定：接收 multipart/form-data 的 `file` 字段，返回 JSON：
`{"invoice_no":"...","invoice_date":"YYYY-MM-DD","seller":"...","buyer":"...","amount":123.45,"tax_amount":7.01}`
或返回 `{"text":"..."}` 由系统内置正则解析。腾讯云/阿里云「增值税发票识别」均可用轻量适配层满足该约定。

## 7. 安全建议

1. `.env` 中的密码/密钥全部替换为强随机值（`openssl rand -hex 48`）
2. 不要修改 compose 中 mysql 的 `ports` 去暴露 3306 到公网
3. 首次登录后立即修改 admin 密码、删除或停用演示账号
4. 建议外层反向代理加 HTTPS（内网可忽略）
5. `data/` 目录设置宿主机权限：`chmod 700 data/mysql data/uploads`

## 8. 常用运维命令

```bash
docker compose logs -f backend                       # 后端日志
docker compose logs -f backup                        # 备份调度日志（与文件日志同步输出）
tail -f data/backups/backup.log                      # 备份执行明细（宿主机可直接看）
cat data/backups/status.json                         # 备份容器自检结果
docker compose exec backup /opt/backup/backup-db.sh  # 立即手工备份数据库
./scripts/backup-now.sh all                          # 立即备份数据库 + 附件（推荐）
docker compose ps                                    # 看各容器状态（backup 应为 healthy）
docker compose restart backend                       # 重启后端
docker compose down                                  # 停止（数据保留在 ./data）
```

> 备份调度器是**容器内的 bash 循环**（每 15 秒检查一次触发文件与定时任务），
> 不依赖 cron，因此 `docker compose ps` 中 `expense-backup` 的健康状态即为调度是否正常运行。

## 9. 故障排查

**上传发票返回 502 / 上传目录不可写**
后端容器内以 `node` 用户运行，宿主机 `./data/uploads` 若属主为 root 会导致无写权限。
镜像入口脚本已自动 `chown`（需重新构建镜像 `docker compose up -d --build` 生效）；
如仍有问题，可在宿主机手动执行：`chown -R 1000:1000 data/uploads`。

**备份页点“立即备份”完全没有文件、也没有 error-db.json（关键）**
这是历史版本的典型故障：备份容器依赖基础镜像里的 cronie + PAM 定时执行，
而 `mysql:8.4` 这类最小化镜像中 cron 任务会**静默不执行**——既没有备份文件，也没有任何报错文件。
当前版本已经彻底移除 cron，改为容器内的 bash 调度循环，行为确定、可观测：

1. 确认容器在跑新版：`docker compose ps`，`expense-backup` 应为 `Up (healthy)`；
   若不是，执行 `docker compose up -d --build` 重建（旧镜像不会自动更新）；
2. 看自检文件：`cat data/backups/status.json`
   （包含 mysqldump 版本、备份目录是否可写、附件目录是否存在、数据库是否连得上）；
3. 看日志：`tail -50 data/backups/backup.log`，或在「备份与恢复」页底部直接看；
4. 绕过调度器直接跑一次：`./scripts/backup-now.sh all`。

**备份文件仍是 0KB**
0KB 说明 `mysqldump` 失败后仍生成了空文件。当前版本已改为：先导出到临时 `.sql`，
校验（必须含 `CREATE TABLE`、大于 2KB）通过后才压缩；压缩后再 `gunzip -t` 校验；
任一环节失败都会写 `data/backups/error-db.json` 并且**不留空文件**。
历史遗留的空备份也会在下次成功备份时自动清理。

**数据库备份报 Access denied**
备份容器优先用业务账号 `${MYSQL_USER}`（容器网络必定可连），失败回退 root。
若 `.env` 里 `MYSQL_USER/MYSQL_PASSWORD` 被改过而数据库里没同步，两者都会失败——
此时以业务账号为准修正 `.env`。注意：`MYSQL_ROOT_HOST=%` 只在数据库**首次初始化**时生效，
已存在的旧数据卷中 root 不允许远程登录，这是正常的，业务账号可用即可。

**容器反复重启**
`docker compose logs backend` 查看 `[uncaughtException]` 日志定位原因。

**前端改动后浏览器无变化**
PWA Service Worker 可能缓存旧页面，强制刷新（Ctrl+F5）即可。

## 10. 升级到 v2.1.0

### 10.1 升级前必须完成

1. 安排维护窗口，升级期间暂停填单、审批、付款和归档。
2. 确认当前目录已有强随机 `JWT_SECRET`，并妥善保留 `.env`。
3. 执行数据库和附件完整备份，确认文件非空且 SHA256 校验通过：

```bash
cd /opt/expense-system   # 按实际生产目录调整
./scripts/backup-now.sh all
./scripts/verify-backups.sh
cp .env .env.before-v2.1.0
```

4. 将 `data/backups/` 中本次备份及 `.env` 额外复制到受控的异地位置。不要只依赖本机副本。
5. 确认磁盘剩余空间足够重建镜像。全程禁止 `docker compose down -v`，不要删除 `data/mysql`、`data/uploads`、`data/backups` 或 `secrets/`。

### 10.2 使用独立源码包覆盖代码

以下示例假设生产目录为 `/opt/expense-system`，压缩包上传到 `/tmp/expense-system-v2.1.0.zip`。压缩包不包含 `.env`、业务数据、密钥和依赖目录，覆盖时仍应显式排除这些目录：

```bash
# 停止旧服务；普通 down 不删除宿主机 data/
cd /opt/expense-system
docker compose down

# 解压到独立临时目录，不直接覆盖生产目录
mkdir -p /tmp/expense-system-v2.1.0
unzip -q /tmp/expense-system-v2.1.0.zip -d /tmp/expense-system-v2.1.0

# 不使用 --delete，保留生产环境中的 .env、data/ 和 secrets/
rsync -a \
  --exclude='.env' --exclude='.env.*' --exclude='.env.example' \
  --exclude='data/' --exclude='secrets/' \
  /tmp/expense-system-v2.1.0/expense-system/ /opt/expense-system/

# 重建并启动四个容器
cd /opt/expense-system
docker compose up -d --build
docker compose ps
docker compose logs --tail=200 backend
curl -fsS http://localhost:8080/api/health
```

> 排除 `.env.example` 是为了避免覆盖生产本地可能修改过的示例配置；首次部署无需此步骤。若没有 `rsync`，应使用等价的非删除式复制命令，逐项保留上述运行时文件。

后端启动会自动执行结构及在途流程迁移。日志出现 `[migrate] done` 后，再检查健康接口包含：

- `flowMatching: "department-amount-hr-v2"`
- `workflow: "configurable-finance-nodes-v1"`
- `branchFinance: "branch-isolation-v1"`

### 10.3 自动迁移内容

- 新增 `branch_finance` 角色、人力费用标识、可配置资金节点、实际处理人、财务范围、分公司认领人和多附件字段。
- 首次升级时，旧流程自动追加“出纳审核 → 出纳付款 → 财务归档”；在途单据补齐后续节点快照，并按升级前状态标记此前已经完成的历史资金环节。
- `schema_migrations` 会记录本次资金节点迁移。以后管理员删除资金节点是合法配置，重启不会再次自动补回。
- 数据库初始化目录 `db/init/` 只服务于全新数据库；已有部署依靠后端启动迁移，不要重复手工导入初始化 SQL。

### 10.4 升级后配置与验收

1. 管理员在用户管理中创建分公司财务账号或添加 `branch_finance` 角色，并为账号设置所属部门；同部门即同一分公司的隔离边界。
2. 在审批流程中配置资金节点：角色级 `branch_finance` 仅允许同部门财务处理；需要跨部门处理时，必须在节点中明确指定人员。
3. 分别用两个不同分公司的财务账号检查队列、详情和附件下载，确认互不可见；再用总公司出纳/财务确认看不到分公司申请。
4. 按 `docs/TESTING.md` 的 v2.1.0 清单验证必填、大写封口、人力分流、多发票/多凭证、Excel 合计、可配置节点、分公司付款意见及归档。
5. 浏览器强制刷新（Ctrl+F5），避免 PWA 继续显示旧版页面。

**回滚注意：** v2.1.0 会修改数据库结构和流程快照。若升级后需要回滚，必须停止写入，并成对恢复旧代码和升级前数据库/附件备份；不能只启动旧代码连接已迁移数据库。恢复备份会覆盖升级后的新增业务数据，执行前应单独留存并评估。

### 10.5 已验证与待服务器验证

交付前已通过前端生产构建、后端语法及全部模块加载检查，完成 31 项核心模块回归和末节点失效专项回归。构建环境没有 Docker，因此真实 MySQL 旧库迁移、四容器健康状态、文件上传下载、浏览器端到端流程和备份恢复仍须在实际服务器验收，不能视为已经部署通过。

## 11. 早期版本历史升级说明

以下是从更早版本升级时仍需了解的兼容性说明：

- 新增 `application_expense_sheets`：图片版费用报销单随报销申请保存；旧独立费用报销单历史表保留，但独立页面和接口已下线；
- 新增 `payment_transactions` 与 `payments.transaction_id`：交易流水号全局唯一，支持单笔/合并付款；启动迁移会把历史非空流水号纳入查重；
- 新增 `cashier`（出纳）角色：已有部署请管理员在用户管理中创建出纳账号或给现有账号增加出纳角色；启动迁移会自动把旧 `user_roles.role` 枚举扩展为包含 `cashier`，财务不再执行审核和付款，只处理已付款归档；
- 报销申请不再由财务审核后直接归档，而是与付款申请一样经出纳审核、付款后再由财务归档；
- 发票表自动补充 `append_reason`、`append_status`、`append_requested_at`、`append_reviewed_by/at`、
  `append_review_comment` 等追加复核字段；后端启动时自动迁移，无需手工执行 SQL；
- 备份容器镜像、入口脚本、compose 健康检查均有变化，`--build` 会重建；
- 升级后进入「备份与恢复」页确认三件事：
  1. 顶部无“调度未运行”告警、`快照自检` 里数据库连接为“正常”；
  2. 点「立即备份数据库」，15 秒左右出现 `db-*.sql.gz`，大小明显大于 1KB；
  3. 页面底部日志区能看到 `manual trigger -> db` / `manual db backup OK`。
