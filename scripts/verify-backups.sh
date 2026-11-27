#!/bin/bash
# 备份完整性校验：批量校验备份目录中的 sha256
# 用法: ./scripts/verify-backups.sh [备份目录]
DIR="${1:-./data/backups}"
fail=0
for f in "$DIR"/*.sha256; do
  [ -f "$f" ] || continue
  if (cd "$DIR" && sha256sum -c "$(basename "$f")" >/dev/null 2>&1); then
    echo "OK    $f"
  else
    echo "FAIL  $f"
    fail=1
  fi
done
[ "$fail" = "0" ] && echo "全部校验通过" || { echo "存在校验失败的备份文件"; exit 1; }
