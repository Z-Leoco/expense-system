# 安全修复清单

对应审查报告（提交 `2951e22`）。按**依赖顺序**排列：前一阶段不做完，后一阶段的修复会被绕过。
每项标注：文件位置 / 现状 / 改法 / 验收。

图例：`P0` 阻断上线 · `P1` 资金与状态安全 · `P2` 数据一致性 · `P3` 加固

---

## 实施状态（sec-v1，已完成）

除 **3.4（明细金额与发票金额比对，按业务要求保持不比对）** 外，其余各项均已落地。
为不破坏现有业务，以下 4 处与原始建议存在**有意的实现差异**：

| 项 | 原建议 | 实际实现 | 原因 |
|---|---|---|---|
| 3.2 空发票号 | 上传时直接 422 | **上传允许并提示，提交时阻断**；草稿/驳回状态可补录号码 | 默认 `OCR_PROVIDER=none` 时所有图片发票都无号码，上传即 422 会让发票完全传不上来 |
| 5.3 容器权限 | `read_only` + `cap_drop` | 仅加 `no-new-privileges:true` | backend entrypoint 需要 `chown` 与写挂载目录，nginx 需要写缓存目录，`read_only` 会导致容器起不来 |
| 5.4 xlsx | 升级到 0.20.2（CDN tarball） | 保持现有版本，`sheetRows: 2000` 限制解析规模 | 官方 npm 源无 0.20.2，CDN  tarball 会让离线/内网服务器 `docker build` 失败 |
| 5.2 MySQL root | 直接移除 root 远程 | `MYSQL_ROOT_HOST` 改为可配置（默认保持兼容） | 现有备份链路依赖 root 回退，直接移除会让备份再次失败；授权后可自行收紧 |

其余偏差说明：

- **1.2 种子**：生产默认只创建 `admin`（密码随机，仅首次启动日志打印一次，`must_change_password=1`），不再创建 `boss/finance/cashier/demo`，也不再播种默认审批流；演示数据需 `SEED_DEMO_USERS=1`。
- **2.5 admin 权限**：新增 `requireBusinessRole`，审批/出纳/财务/归档必须真实持有岗位角色；`canAct` 中 admin 不再能代审指定审批人。默认 `admin` 账号本身拥有全部岗位角色，因此原有使用方式不受影响；**只给了 admin 角色的账号需要另行分配岗位角色**。
- **4.3 发票查询**：不做硬角色阻断，而是按数据范围隔离——财务/出纳/审批人/管理员查全部，普通申请人只能查自己申请下的发票（页面功能不受影响）。
- **4.4 枚举接口**：`/admin/user-options`、`/admin/departments` 限定 `admin/approver`，这两个接口只被流程与部门管理页使用。
- **附加修复**：发票信息 PUT 改为部分更新，只补录号码时不再清空其它 OCR 字段；详情页发票删除按钮仅在草稿/驳回状态显示；报销明细行支持补录发票号码。

## 原始清单（保留作为对照）

---

## 阶段 0：数据库前置（先做，后面都依赖）

### 0.1 新增字段与索引

文件：`backend/src/migrate.js`（在 `migrate()` 内追加）、`db/init/01_schema.sql`

```sql
-- 会话吊销
ALTER TABLE users ADD COLUMN token_version INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN must_change_password TINYINT NOT NULL DEFAULT 0;

-- 发票唯一占用（空号不占用）
ALTER TABLE invoices ADD COLUMN dedup_key VARCHAR(40) NULL;
ALTER TABLE invoices ADD UNIQUE KEY uk_invoice_dedup (dedup_key);

-- 审批步骤唯一
ALTER TABLE approval_steps ADD UNIQUE KEY uk_step_order (application_id, step_order);

-- 金额差异说明
ALTER TABLE applications ADD COLUMN amount_diff_reason VARCHAR(500) DEFAULT '';
```

历史数据必须先清理，否则加索引失败：

```sql
-- 1) 找重复（应返回 0 行才可继续）
SELECT invoice_no, COUNT(*) c FROM invoices
WHERE invoice_no <> '' GROUP BY invoice_no HAVING c > 1;

-- 2) 重复的先置空 dedup_key，由财务人工裁定
UPDATE invoices SET dedup_key = NULL
WHERE invoice_no IN (
  SELECT invoice_no FROM (
    SELECT invoice_no FROM invoices WHERE invoice_no <> '' GROUP BY invoice_no HAVING COUNT(*) > 1
  ) t
);

-- 3) 其余回填
UPDATE invoices SET dedup_key = NULLIF(invoice_no, '');
```

验收：`SHOW INDEX FROM invoices` 出现 `uk_invoice_dedup`；重复检查 SQL 返回 0 行。

---

## 阶段 1：凭据与会话（P0）

### 1.1 禁止弱 JWT 密钥启动

文件：`backend/src/config.js:15`

现状：`jwtSecret: process.env.JWT_SECRET || 'dev-insecure-secret-change-me'`

改法：

```js
const jwtSecret = process.env.JWT_SECRET || '';
const weak = !jwtSecret || jwtSecret.length < 32
  || ['dev-insecure-secret-change-me', 'change-me', 'secret'].includes(jwtSecret);
if (weak) {
  console.error('[config] 拒绝启动：JWT_SECRET 必须为 >=32 位随机字符串');
  process.exit(1);
}
module.exports = { /* ... */ jwtSecret };
```

同步：`docker-compose.yml` backend 环境加 `STRICT_CONFIG: '1'`；`.env.example` 改为
`JWT_SECRET=` 并注释 `openssl rand -hex 32`。

验收：不设 `JWT_SECRET` 时 `docker compose up backend` 立即退出并打印该错误。

### 1.2 取消演示账号硬编码密码

文件：`backend/src/services/seed.js:17-31`

现状：`boss/finance/cashier/demo` 使用公开固定密码，`admin` 回落到 `Admin@123`。

改法：

- `admin` 密码只取 `process.env.ADMIN_PASSWORD`，为空则 `crypto.randomBytes(12).toString('base64url')` 并**只打印一次**；
- 四个演示账号仅在 `SEED_DEMO_USERS=1` 时创建，且密码同样随机；
- 创建后置 `must_change_password = 1`。

文件：`backend/src/routes/auth.js`（登录响应加 `must_change_password`）、
`backend/src/routes/auth.js` 改密接口（改密后置 0）。

验收：全新库启动日志无明文默认密码；`SEED_DEMO_USERS` 未设置时 `users` 只有 1 条。

### 1.3 JWT 可吊销

文件：`backend/src/routes/auth.js:29`、`backend/src/middleware/auth.js:12-19`

现状：token 只含 `uid`，改密/停用后旧 token 仍有效至 12h。

改法：

```js
// 签发
jwt.sign({ uid, ver: rows[0].token_version }, config.jwtSecret, { expiresIn: config.jwtExpiresIn })

// 校验（middleware/auth.js）
if (Number(payload.ver || 0) !== Number(rows[0].token_version || 0)) {
  return res.status(401).json({ error: '登录状态已失效，请重新登录' });
}
```

触发递增 `token_version` 的位置：改密、管理员重置密码、停用用户、`admin.js` 修改角色。

验收：A 浏览器登录后改密，A 的旧 token 下一次请求返回 401。

### 1.4 下载令牌改为短期票据

文件：`backend/src/middleware/auth.js:9-10`、`frontend/src/views/ApplicationDetail.vue`（`zipUrl`、发票下载链接）

现状：长期 JWT 直接拼在 URL，会进入浏览器历史、Nginx access log、Referer。

改法：

- 新增 `POST /api/files/ticket`，用当前登录态换取 `60s` 有效、`scope: 'file'`、绑定 `uid` 的 JWT；
- `authRequired` 的 `?token=` 分支只接受 `scope === 'file'` 的票据，且仅 GET；
- 前端下载改为先取票据再拼 URL，或直接 `fetch` + `Blob`。

验收：用登录返回的正式 JWT 拼 `?token=` 请求下载应返回 401。

---

## 阶段 2：状态机与并发（P1）

统一模式：**事务 + `SELECT ... FOR UPDATE` + 带状态条件的 UPDATE + 校验 `affectedRows`**。

### 2.1 审批动作加锁

文件：`backend/src/routes/approvals.js:66-108`

现状：事务外读 `app`/`steps`，更新 SQL 无状态条件，双请求可重复推进或覆盖。

改法（替换 66-108 的读取与更新顺序）：

```js
const conn = await getConn();
try {
  await conn.beginTransaction();
  const [[app]] = await conn.query('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.appId]);
  if (!app) { await conn.rollback(); return res.status(404).json({ error: '申请不存在' }); }
  if (app.status !== 'approving') { await conn.rollback(); return res.status(409).json({ error: '该申请不在审批中' }); }

  const [steps] = await conn.query(
    'SELECT * FROM approval_steps WHERE application_id = ? ORDER BY step_order FOR UPDATE', [app.id]);
  const step = engine.currentStep(steps, app.current_step, app.applicant_id);
  const check = engine.canAct(step, app, req.user);
  if (!check.ok) { await conn.rollback(); return res.status(403).json({ error: check.error }); }

  const [r] = await conn.query(
    "UPDATE approval_steps SET status=?, comment=?, acted_at=NOW() WHERE id=? AND status='pending'",
    [action === 'reject' ? 'rejected' : 'approved', (comment || '').trim(), step.id]);
  if (r.affectedRows !== 1) { await conn.rollback(); return res.status(409).json({ error: '该步骤已被处理，请刷新' }); }
  // 后续 current_step / finance_review 更新保持在同一事务内
} catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
```

注意：`engine.repairApplicationSteps` 也会写库，需在同一 `conn` 上执行，或改成在拿到锁后再调用。

验收：并发两个 `approve` 请求，一个 200、一个 409，`approval_steps` 只有一条 `approved`。

### 2.2 出纳审核加锁

文件：`backend/src/routes/finance.js:72-86`

改法：

```js
const conn = await getConn();
await conn.beginTransaction();
const [[app]] = await conn.query('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.id]);
if (!app || app.status !== 'finance_review') { await conn.rollback(); return res.status(409).json({ error: '该申请不在待出纳审核环节' }); }
const [r] = await conn.query(
  "UPDATE applications SET status=?, finance_comment=?, finished_at=IF(?='rejected',NOW(),finished_at) WHERE id=? AND status='finance_review'",
  [nextStatus, (comment || '').trim(), nextStatus, app.id]);
if (r.affectedRows !== 1) { await conn.rollback(); return res.status(409).json({ error: '状态已变更，请刷新' }); }
// auditTx(conn, ...) 同事务
await conn.commit();
```

验收：同时发出纳 approve 与 reject，只生效一个。

### 2.3 归档加锁并拦截待复核发票

文件：`backend/src/routes/finance.js:172-178`

改法：事务 + `FOR UPDATE`，并在归档前检查：

```js
const [[pending]] = await conn.query(
  "SELECT COUNT(*) c FROM invoices WHERE application_id = ? AND append_status = 'pending'", [app.id]);
if (pending.c > 0) { await conn.rollback(); return res.status(409).json({ error: '该单存在待复核的追加发票，不能归档' }); }
```

验收：有 `append_status='pending'` 的申请归档返回 409。

### 2.4 撤回加状态条件

文件：`backend/src/routes/applications.js:316-325`

现状：先读状态再更新，两次点击可把已进入出纳的单据改成 `cancelled`。

改法：`UPDATE applications SET status='cancelled' WHERE id=? AND status='approving'` + `affectedRows` 校验；
`approval_steps` 的"已有审批动作"检查放进同一事务。

验收：连续两次撤回，第二次返回 409。

### 2.5 移除 admin 隐式代审

文件：`backend/src/middleware/auth.js:29`、`backend/src/services/approvalEngine.js`（`canAct` 中 admin 分支）

现状：`requireRole` 对 admin 无条件放行，admin 可代审任何步骤、执行出纳和财务动作。

改法：

- `requireRole` 拆为严格模式：`requireRole(...roles)` 不再自动放行 admin；
- 新增 `requireAdmin`，仅用于用户/部门/流程管理；
- 业务路由（审批、出纳、财务）去掉 admin 兜底；
- 确需超管代办时，走独立接口 `POST /api/admin/override/:appId`，要求填写原因、二次确认，并写 `override` 审计。

验收：仅有 admin 角色的账号调用 `/api/finance/:id/pay` 返回 403。

---

## 阶段 3：发票冻结与查重（P2）

### 3.1 提交后发票不可改不可删

文件：`backend/src/routes/invoices.js:206-235`（PUT）、`238-251`（DELETE）

现状：只要不是 `archived/cancelled` 就能改能删，包括 `approving/finance_review/approved/paid`。

改法：

```js
const EDITABLE = ['draft', 'rejected'];
const DELETABLE = ['draft', 'rejected'];

if (!EDITABLE.includes(app.status)) {
  // 财务仅允许修正 OCR 字段（日期/销售方/买方/税额），号码与金额冻结
  const financeFieldsOnly = isFinance && ['approving', 'finance_review'].includes(app.status);
  if (!financeFieldsOnly) return res.status(409).json({ error: '申请已进入审批，发票信息已冻结，如需更正请作废后重新上传' });
}
```

DELETE 同理，只允许 `draft/rejected`；其他状态走"作废发票"接口（置 `dedup_key=NULL`、
`voided_at`、`void_reason`，保留记录与文件）。

同步：`UPLOAD_APPEND`（`invoices.js:57`）移除 `archived`。

验收：`approving` 状态下 PUT 发票号码返回 409；`archived` 状态下上传返回 400。

### 3.2 空发票号不得入库

文件：`backend/src/routes/invoices.js:88`、`backend/src/routes/expense.js`（明细上传分支）、`backend/src/routes/applications.js:250-267`

现状：OCR 未识别出号码时以 `invoice_no=''` 入库，查重条件 `invoice_no <> ''` 直接跳过，
等于免费获得一张无法查重的发票。

改法：

- `invoices.js`：`if (!f.invoice_no) return res.status(422).json({ error: '未识别到发票号码，请手工录入后再上传' })`，
  并新增 `PATCH /invoices/:id/number` 只允许在 `draft/rejected` 下补号；
- `expense.js`：识别不出号码的图片只能作为 `attachments`（凭证），不写 `invoices`；
- `applications.js` 提交：`SELECT COUNT(*) FROM invoices WHERE application_id=? AND invoice_no=''` 必须为 0。

验收：上传无号码图片作为发票返回 422；作为凭证可正常提交。

### 3.3 dedup_key 写入与释放

文件：`backend/src/routes/invoices.js`（上传/追加/复核）、`backend/src/routes/applications.js`（提交/驳回/撤回）

改法：

- 插入发票时 `dedup_key = invoice_no || null`，并捕获 `ER_DUP_ENTRY` 返回 409；
- 申请被驳回/撤回时：`UPDATE invoices SET dedup_key=NULL WHERE application_id=?`；
- 重新提交时按当前 `invoice_no` 重建 `dedup_key`，冲突则阻断提交。

这样"先查后插"的并发窗口由数据库唯一索引兜底。

验收：两个请求并发上传同一发票号码，一个成功、一个 409（`ER_DUP_ENTRY`）。

### 3.4 明细金额与发票金额比对

文件：`backend/src/routes/applications.js:249` 附近（提交前）

改法：

```js
const [[sum]] = await conn.query(
  `SELECT
     (SELECT COALESCE(SUM(amount),0) FROM expense_items WHERE application_id=?) AS items,
     (SELECT COALESCE(SUM(amount),0) FROM invoices WHERE application_id=? AND append_status<>'pending') AS inv`,
  [app.id, app.id]);
const diff = Math.abs(Number(sum.items) - Number(sum.inv));
if (diff > Math.max(1, Number(sum.inv) * 0.01) && !(b.amount_diff_reason || '').trim()) {
  return res.status(400).json({ error: `报销明细合计与发票合计相差 ${diff.toFixed(2)} 元，请填写差异说明` });
}
```

保存 `amount_diff_reason`；有差异的单据在出纳审核列表加显著标记。

验收：明细 1000、发票 100 且无说明时提交返回 400。

---

## 阶段 4：审计与数据隔离（P2/P3）

### 4.1 审计同事务

文件：`backend/src/middleware/audit.js:4-22`

现状：`catch` 后仅打印，失败不影响业务；且多数调用在 `commit` 之后。

改法：

```js
async function auditTx(conn, req, action, entityType, entityId, detail) {
  await conn.query('INSERT INTO audit_logs(...) VALUES(...)', [...]); // 失败直接抛出 → 业务回滚
}
```

逐处替换：`approvals.js`、`finance.js`、`invoices.js`、`applications.js` 中的
`await audit(...)` 移到 `commit()` 之前，并改用 `auditTx(conn, ...)`。
保留 `audit()` 仅用于只读或非关键操作。

### 4.2 客户端 IP 取可信值

文件：`backend/src/middleware/audit.js:6`

现状：取 `X-Forwarded-For` 第一段，客户端可伪造。

改法：`const ip = req.ip || req.socket.remoteAddress || '';`
配合 `index.js` 已有 `app.set('trust proxy', 1)`（只信任一层 Nginx）。

### 4.3 发票查询隔离

文件：`backend/src/routes/invoices.js:254-269`

现状：任意登录用户可查全公司发票号码、销售方、金额、申请人。

改法：加 `requireRole('finance', 'cashier', 'admin', 'approver')`，
非财务角色追加 `AND a.applicant_id = ?`；并对查询加 `10 次/分钟` 限流。

### 4.4 用户/部门枚举收敛

文件：`backend/src/routes/admin.js:125-132`（departments）、`366-375`（user-options）

改法：`user-options` 只返回 `id, name`，且仅对 `approver/finance/admin` 开放；
`departments` 全量列表限制为登录用户可读但只返回 `id, name`，不含 `manager` 等敏感字段。

---

## 阶段 5：部署与网络（P3）

### 5.1 Nginx 安全头与日志脱敏

文件：`frontend/nginx.conf`

```nginx
add_header X-Content-Type-Options nosniff always;
add_header X-Frame-Options DENY always;
add_header Referrer-Policy strict-origin-when-cross-origin always;
add_header Content-Security-Policy "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'" always;
# 日志只记路径，不记 query（避免 token 落盘）
log_format safe '$remote_addr - $remote_user [$time_local] "$request_method $uri $server_protocol" $status $body_bytes_sent';
access_log /var/log/nginx/access.log safe;
```

若对外网提供，必须在受控反代终止 TLS 并启用 HSTS。

### 5.2 MySQL root 与备份账号

文件：`docker-compose.yml:9-14,91-95`、`scripts/restore-db.sh:27`、`backup/backup-db.sh`

改法：

- `MYSQL_ROOT_HOST` 改为默认不设（仅 localhost）；
- 备份容器使用 `DB_USER/DB_PASSWORD`（只读权限账号），删除 root 回退分支；
- 恢复脚本改用 `MYSQL_PWD` 环境变量，避免密码出现在 `ps`。

### 5.3 容器最小权限

文件：`docker-compose.yml`

```yaml
backend:
  read_only: true
  tmpfs: [/tmp]
  security_opt: [no-new-privileges:true]
  cap_drop: [ALL]
frontend:
  read_only: true
  tmpfs: [/var/cache/nginx, /var/run]
  security_opt: [no-new-privileges:true]
```

注意：`read_only` 下需把 `uploads`、`backup` 挂载点保留可写，先在测试环境验证。

### 5.4 依赖升级

文件：`backend/package.json:24`

`xlsx` 当前 `^0.18.5`，存在 GHSA-4r6h-8v6p-xvw6（原型污染）与 GHSA-5pgg-2g8v-p4x9（ReDoS）。

改法：升级到 `0.20.2`（npm 官方源未发布，需用 `https://cdn.sheetjs.com/xlsx-0.20.2/xlsx-0.20.2.tgz`），
并在解析前限制行数（如 2000 行）与文件大小；CI 加入 `npm audit --omit=dev`。

---

## 阶段 6：可观测与回归

### 6.1 新增回归用例

文件：`docs/TESTING.md`

必须覆盖：

1. 双并发审批 → 一 200 一 409；
2. 审批与撤回并发 → 撤回 409；
3. 出纳 approve/reject 并发 → 只生效一个；
4. 同一发票号并发上传 → 一成功一 409；
5. `approving` 下修改/删除发票 → 409；
6. 空号码发票提交 → 阻断；
7. 有 `pending` 追加时归档 → 409；
8. 禁用 JWT_SECRET 启动 → 退出；
9. 旧 token 在改密后 → 401；
10. 普通申请人查他人发票 → 403。

### 6.2 版本标识

文件：`backend/src/index.js`（`/api/health`）、`backend/src/migrate.js`

追加 `securityHardening: 'sec-v1'`，便于确认服务器实际运行版本。

---

## 执行顺序汇总

| 序号 | 阶段 | 事项 | 阻塞关系 |
|---|---|---|---|
| 1 | 0.1 | 加字段、索引、`dedup_key` 回填 | 阻塞 2.1、3.3 |
| 2 | 1.1 | 强制 JWT_SECRET | 独立 |
| 3 | 1.2 | 取消默认密码 | 独立 |
| 4 | 1.3 | token_version 吊销 | 依赖 0.1 |
| 5 | 2.1 | 审批加锁 | 依赖 0.1 |
| 6 | 2.2 | 出纳审核加锁 | 独立 |
| 7 | 2.3 | 归档加锁 + pending 拦截 | 独立 |
| 8 | 2.4 | 撤回状态条件 | 独立 |
| 9 | 2.5 | 移除 admin 代审 | 需同步改前端菜单判断 |
| 10 | 3.1 | 发票冻结 | 独立 |
| 11 | 3.2 | 空号阻断 | 独立 |
| 12 | 3.3 | dedup_key 写入/释放 | 依赖 0.1、3.1 |
| 13 | 3.4 | 金额比对 | 依赖 0.1 |
| 14 | 4.1 | 审计同事务 | 依赖 2.x 事务改造 |
| 15 | 4.2 | IP 取值 | 独立 |
| 16 | 4.3 | 发票查询隔离 | 独立 |
| 17 | 4.4 | 用户枚举收敛 | 需检查前端调用点 |
| 18 | 5.1 | Nginx 安全头 | 独立 |
| 19 | 5.2 | 备份账号 | 需同步 `.env` 与恢复脚本 |
| 20 | 5.3 | 容器最小权限 | 需测试挂载可写性 |
| 21 | 5.4 | xlsx 升级 | 需回归 Excel 解析 |
| 22 | 6.x | 回归用例与版本标识 | 最后 |

**不建议跳过的三项**：`1.1`、`2.1`、`3.1`。它们分别对应"密钥公开即可接管系统"、
"并发可重复推进审批"、"审批后仍能改发票"，是当前最容易被实际利用的路径。
