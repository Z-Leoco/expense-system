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

## 10. 升级本版本时的说明

覆盖代码（保留 `data/`、`.env`）后执行 `docker compose up -d --build`：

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
