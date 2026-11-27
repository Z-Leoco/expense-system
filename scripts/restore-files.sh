#!/bin/bash
# 发票附件恢复脚本（在宿主机上执行）
# 用法: ./scripts/restore-files.sh data/backups/files-20261117-024000.tar.gz
set -e

BACKUP_FILE="$1"
UPLOAD_DIR="${2:-./data/uploads}"
if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
  echo "用法: $0 <备份文件.tar.gz> [目标上传目录]"; exit 1
fi

# 1. 完整性校验
if [ -f "$BACKUP_FILE.sha256" ]; then
  echo ">> 校验备份完整性..."
  (cd "$(dirname "$BACKUP_FILE")" && sha256sum -c "$(basename "$BACKUP_FILE").sha256") || { echo "校验失败，备份文件已损坏"; exit 1; }
fi

echo ">> 警告：即将把 $BACKUP_FILE 解压覆盖到 $UPLOAD_DIR"
read -r -p "输入 yes 确认: " confirm
[ "$confirm" = "yes" ] || { echo "已取消"; exit 0; }

# 2. 先备份当前目录，再解包
mkdir -p "$UPLOAD_DIR"
SAFETY="./data/uploads-pre-restore-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -czf "$SAFETY" -C "$UPLOAD_DIR" . 2>/dev/null || true
echo ">> 当前附件已临时打包到 $SAFETY"

tar -xzf "$BACKUP_FILE" -C "$UPLOAD_DIR"
echo ">> 附件恢复完成。文件位于 $UPLOAD_DIR（该目录由 docker-compose 挂载进 backend/backup 容器，无需重启）"
