#!/usr/bin/env bash
# 立即执行一次备份（在宿主机 expense-system 目录下运行）
#
# 用途：绕过容器内的调度器，直接调用备份脚本，用于排障与临时手动备份。
# 用法：
#   ./scripts/backup-now.sh db      备份数据库
#   ./scripts/backup-now.sh files   备份发票附件
#   ./scripts/backup-now.sh all     两者都备份
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

target="${1:-all}"

run() {
  echo "==> 执行 $1 备份 ..."
  docker compose exec -T backup "/opt/backup/backup-$1.sh"
  echo "==> 退出码：$?"
}

case "$target" in
  db) run db ;;
  files) run files ;;
  all) run db; run files ;;
  *) echo "用法：$0 [db|files|all]"; exit 1 ;;
esac

echo
echo "==> 当前备份目录内容（宿主机）："
ls -lh data/backups 2>/dev/null | tail -20
echo
echo "==> 调度器自检（status.json）："
cat data/backups/status.json 2>/dev/null || echo "（未找到 status.json，说明备份容器未启动或未运行新版本）"
