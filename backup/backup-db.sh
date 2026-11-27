#!/bin/bash
# 数据库备份：mysqldump -> 校验 -> gzip -> sha256 -> 保留策略 -> NAS 同步
#
# 重要设计（历史故障修复）：
# 1) 先 dump 到临时 .sql 文件，再压缩。旧版直接 `mysqldump | gzip > out`，一旦
#    mysqldump 失败（如账号无权限），pipefail 立即中断，留下 0 字节/20 字节的空备份。
# 2) 密码用 MYSQL_PWD 传入，避免命令行泄漏与告警污染。
# 3) --no-tablespaces：避免需要 PROCESS 权限（普通业务账号通常没有）。
# 4) 失败原因写入 /backup/error-db.json，Web 端可直接看到，而不是只留一个空文件。
set -uo pipefail
source "$(dirname "$0")/common.sh"

OUT="$BK_DIR/db-$(ts).sql.gz"
TMP="/tmp/backup-db-$$.sql"
ERR="/tmp/backup-db-$$.err"
trap 'rm -f "$TMP" "$ERR"' EXIT

echo "[$(now_str)] starting database backup -> $OUT"

# try_dump <user> <password>
try_dump() {
  local u="$1" p="$2"
  rm -f "$TMP"
  MYSQL_PWD="$p" mysqldump \
    --host="$DB_HOST" --port="${DB_PORT:-3306}" --user="$u" \
    --default-character-set=utf8mb4 --single-transaction --quick --skip-lock-tables \
    --no-tablespaces --hex-blob --triggers \
    --databases "$DB_NAME" > "$TMP" 2>"$ERR"
  local rc=$?
  if [ $rc -ne 0 ]; then return $rc; fi
  # 产物自检：必须包含建表语句
  if ! grep -q 'CREATE TABLE' "$TMP"; then
    echo "dump 输出中没有 CREATE TABLE（数据库为空或权限不足）" > "$ERR"
    return 1
  fi
  return 0
}

FAIL_MSG=""
if try_dump "$DB_USER" "$DB_PASSWORD"; then
  :
elif [ -n "${DB_ROOT_USER:-}" ] && [ -n "${DB_ROOT_PASSWORD:-}" ]; then
  # 业务账号权限不足时，回退到 root（同样需能远程连接）
  echo "[$(now_str)] dump with '$DB_USER' failed, retry with '$DB_ROOT_USER'"
  FAIL_MSG="$(cat "$ERR" 2>/dev/null)"
  if try_dump "$DB_ROOT_USER" "$DB_ROOT_PASSWORD"; then
    FAIL_MSG=""
  else
    FAIL_MSG="${FAIL_MSG} | root: $(cat "$ERR" 2>/dev/null)"
  fi
else
  FAIL_MSG="$(cat "$ERR" 2>/dev/null)"
fi

if [ -n "$FAIL_MSG" ]; then
  echo "[$(now_str)] ERROR: mysqldump failed: $FAIL_MSG" >&2
  write_error db "mysqldump 失败：$FAIL_MSG"
  rm -f "$OUT"
  exit 1
fi

SQL_SIZE=$(stat -c%s "$TMP")
if [ "$SQL_SIZE" -lt 2000 ]; then
  echo "[$(now_str)] ERROR: dump file too small (${SQL_SIZE}B)" >&2
  write_error db "备份内容异常：仅 ${SQL_SIZE} 字节，疑似导出失败"
  rm -f "$OUT"
  exit 1
fi

if ! gzip -9 -c "$TMP" > "$OUT"; then
  echo "[$(now_str)] ERROR: gzip failed" >&2
  write_error db "压缩失败，请检查磁盘空间"
  rm -f "$OUT"
  exit 1
fi

# 产物校验：非空且 gzip 完整可解
SIZE=$(stat -c%s "$OUT" 2>/dev/null || echo 0)
if [ "$SIZE" -lt 200 ] || ! gunzip -t "$OUT" 2>/dev/null; then
  echo "[$(now_str)] ERROR: database backup file invalid (size=${SIZE}B)" >&2
  write_error db "备份文件校验失败（size=${SIZE}B），请检查磁盘空间与数据库账号权限"
  rm -f "$OUT"
  exit 1
fi

# 清理历史遗留的 0 字节空备份（旧版本缺陷产物），避免误当作可用备份
find "$BK_DIR" -maxdepth 1 -name 'db-*.sql.gz' -size -200c -print -delete

write_manifest db "$OUT"
apply_retention 'db-*.sql.gz*'
apply_retention 'manifest-db-*.json'
