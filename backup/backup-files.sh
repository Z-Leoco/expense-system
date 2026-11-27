#!/bin/bash
# 发票附件备份：tar.gz 打包 -> 校验 -> sha256 -> 保留策略 -> NAS 同步
set -uo pipefail
source "$(dirname "$0")/common.sh"

OUT="$BK_DIR/files-$(ts).tar.gz"
echo "[$(now_str)] starting files backup -> $OUT"

if [ ! -d "$UPLOAD_DIR" ]; then
  echo "[$(now_str)] ERROR: upload dir $UPLOAD_DIR not found" >&2
  write_error files "附件目录 $UPLOAD_DIR 不存在，请检查 docker-compose 卷挂载"
  exit 1
fi

if ! tar -czf "$OUT" -C "$UPLOAD_DIR" . 2>/tmp/backup-files-$$.err; then
  MSG=$(cat /tmp/backup-files-$$.err 2>/dev/null)
  rm -f /tmp/backup-files-$$.err
  echo "[$(now_str)] ERROR: tar failed: $MSG" >&2
  write_error files "附件打包失败：$MSG"
  rm -f "$OUT"
  exit 1
fi
rm -f /tmp/backup-files-$$.err

SIZE=$(stat -c%s "$OUT" 2>/dev/null || echo 0)
if [ "$SIZE" -lt 50 ] || ! gzip -t "$OUT" 2>/dev/null; then
  echo "[$(now_str)] ERROR: files backup invalid (size=${SIZE}B)" >&2
  write_error files "附件备份校验失败（size=${SIZE}B），请检查磁盘空间"
  rm -f "$OUT"
  exit 1
fi

write_manifest files "$OUT"
apply_retention 'files-*.tar.gz*'
apply_retention 'manifest-files-*.json'
