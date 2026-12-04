#!/usr/bin/env bash
# 强制终结一张未付款申请单：记录保留，状态变为 cancelled（页面显示“已撤回”）。
#
# 用法（在服务器项目目录执行）：
#   ./scripts/force-cancel-application.sh PAY20261203-0004
#   ./scripts/force-cancel-application.sh PAY20261203-0004 --yes   # 跳过人工确认
#
# 安全保护：单号格式校验、付款/归档拦截、执行前数据库备份、事务与状态条件更新。
set -euo pipefail

cd "$(dirname "$0")/.." || exit 1

APP_NO="${1:-}"
ASSUME_YES="${2:-}"

if [[ -z "$APP_NO" || "$APP_NO" == "-h" || "$APP_NO" == "--help" ]]; then
  echo "用法：$0 <申请单号> [--yes]"
  echo "示例：$0 PAY20261203-0004"
  exit 1
fi
if [[ -n "$ASSUME_YES" && "$ASSUME_YES" != "--yes" ]]; then
  echo "第二个参数只允许 --yes"
  exit 1
fi
# app_no 是字母数字、下划线和短横线；拒绝引号等 SQL 特殊字符。
if [[ ! "$APP_NO" =~ ^[A-Za-z0-9_-]{1,32}$ ]]; then
  echo "错误：单号格式无效，只允许字母、数字、下划线和短横线，最长 32 位。"
  exit 1
fi
RUNNING_SERVICES="$(docker compose ps --status running --services)"
if [[ $'\n'"$RUNNING_SERVICES"$'\n' != *$'\nmysql\n'* ]]; then
  echo "错误：mysql 容器未运行，请先执行 docker compose up -d mysql。"
  exit 1
fi

mysql_exec() {
  docker compose exec -T mysql sh -c \
    'exec mysql --batch --raw --skip-column-names -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"'
}

# 执行前预览；此查询不修改任何数据。
INFO="$(mysql_exec <<SQL
SELECT CONCAT_WS('|', a.id, a.status, a.current_step,
  EXISTS(SELECT 1 FROM payments p WHERE p.application_id = a.id))
FROM applications a
WHERE a.app_no = '$APP_NO';
SQL
)"

if [[ -z "$INFO" ]]; then
  echo "错误：未找到申请单 $APP_NO，未做任何修改。"
  exit 1
fi
IFS='|' read -r APP_ID APP_STATUS CURRENT_STEP HAS_PAYMENT <<< "$INFO"

echo "申请单号：$APP_NO"
echo "内部 ID：$APP_ID"
echo "当前状态：$APP_STATUS"
echo "当前审批级别：$CURRENT_STEP"
echo "存在付款记录：$HAS_PAYMENT"

if [[ "$HAS_PAYMENT" == "1" || "$APP_STATUS" == "paid" || "$APP_STATUS" == "archived" ]]; then
  echo "拒绝执行：该申请已付款或已归档，不能强制终结。"
  exit 1
fi
case "$APP_STATUS" in
  draft|approving|rejected|finance_review|approved) ;;
  cancelled)
    echo "该申请已经是 cancelled，无需重复操作。"
    exit 0
    ;;
  *)
    echo "拒绝执行：未知状态 $APP_STATUS。"
    exit 1
    ;;
esac

if [[ "$ASSUME_YES" != "--yes" ]]; then
  echo
  echo "警告：此操作将绕过正常审批流程，把申请置为 cancelled（页面显示“已撤回”）。"
  echo "申请、发票和附件不会删除；待审批步骤将关闭，发票号码占用将释放。"
  read -r -p "输入 yes 确认继续：" CONFIRM
  if [[ "$CONFIRM" != "yes" ]]; then
    echo "已取消，未做任何修改。"
    exit 0
  fi
fi

# 写入前强制备份数据库；备份容器不可用或备份失败时停止。
echo
echo "==> 正在备份数据库..."
docker compose exec -T backup /opt/backup/backup-db.sh

echo "==> 正在终结申请单..."
# 如果 SQL 中途出错，客户端连接关闭时未提交事务会由 MySQL 自动回滚。
# 所有后续写入均受 @affected = 1 限制；状态竞争导致主更新为 0 行时不会产生副作用。
RESULT="$(mysql_exec <<SQL
START TRANSACTION;

SELECT id INTO @app_id
FROM applications
WHERE app_no = '$APP_NO'
FOR UPDATE;

UPDATE applications
SET status = 'cancelled',
    current_step = 0,
    finished_at = NOW()
WHERE id = @app_id
  AND status IN ('draft', 'approving', 'rejected', 'finance_review', 'approved')
  AND NOT EXISTS (
    SELECT 1 FROM payments WHERE application_id = @app_id
  );

SET @affected = ROW_COUNT();

UPDATE approval_steps
SET status = 'skipped',
    comment = '管理员后台强制终结',
    acted_at = NOW()
WHERE application_id = @app_id
  AND status = 'pending'
  AND @affected = 1;

UPDATE invoices
SET dedup_key = NULL
WHERE application_id = @app_id
  AND @affected = 1;

INSERT INTO audit_logs
  (user_id, user_name, action, entity_type, entity_id, detail, ip)
SELECT NULL, '后台脚本', 'force_cancel', 'application', CAST(@app_id AS CHAR),
       CONCAT('单号 $APP_NO：管理员通过 scripts/force-cancel-application.sh 强制终结'),
       '127.0.0.1'
FROM DUAL
WHERE @affected = 1;

SELECT CONCAT('AFFECTED=', @affected);
COMMIT;

SELECT CONCAT_WS('|', app_no, status, current_step, finished_at)
FROM applications
WHERE id = @app_id;
SQL
)"

echo "$RESULT"
if ! grep -q '^AFFECTED=1$' <<< "$RESULT"; then
  echo "错误：主记录未更新，可能状态已变化或刚产生付款记录；事务未产生有效修改。"
  exit 1
fi
if ! grep -q "^${APP_NO}|cancelled|0|" <<< "$RESULT"; then
  echo "错误：提交后验证失败，请立即检查数据库或从刚才的备份恢复。"
  exit 1
fi

echo
echo "完成：$APP_NO 已强制终结，页面状态为“已撤回”。"
