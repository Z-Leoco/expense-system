#!/bin/bash
# 数据库恢复脚本（在宿主机上执行）
# 用法: ./scripts/restore-db.sh data/backups/db-20261117-020000.sql.gz
set -e

BACKUP_FILE="$1"
if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
  echo "用法: $0 <备份文件.sql.gz>"; exit 1
fi

# 1. 完整性校验
if [ -f "$BACKUP_FILE.sha256" ]; then
  echo ">> 校验备份完整性..."
  (cd "$(dirname "$BACKUP_FILE")" && sha256sum -c "$(basename "$BACKUP_FILE").sha256") || { echo "校验失败，备份文件已损坏"; exit 1; }
fi

# 2. 读取环境变量
set -a; [ -f .env ] && source .env; set +a

echo ">> 警告：即将用 $BACKUP_FILE 覆盖数据库 ${MYSQL_DATABASE:-expense_db} 的全部内容！"
read -r -p "输入 yes 确认: " confirm
[ "$confirm" = "yes" ] || { echo "已取消"; exit 0; }

# 3. 恢复
echo ">> 正在恢复..."
gunzip -c "$BACKUP_FILE" | docker compose exec -T mysql \
  mysql -u root -p"$MYSQL_ROOT_PASSWORD"

echo ">> 恢复完成。建议重启后端以清理连接池：docker compose restart backend"
