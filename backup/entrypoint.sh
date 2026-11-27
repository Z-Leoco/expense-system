#!/bin/bash
# 备份容器入口：内置调度循环（不依赖 cron / PAM）
#
# 历史故障记录：
#   早期版本依赖基础镜像里的 cronie + PAM 定时执行 runner.sh。在最小化镜像中
#   cron 任务会静默失败（无日志、无 error-*.json），外部表现就是
#   “点了立即备份，但既没有备份文件、也没有任何报错文件”。
#   本版本改为纯 bash 循环：每 15 秒检查一次触发文件与定时任务，
#   并把自检结果写入 /backup/status.json、把全部输出写入 /backup/backup.log，
#   两者都在宿主机 ./data/backups 下，Web 端“备份与恢复”页直接读取展示。
set -u

export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export TZ="${TZ:-Asia/Shanghai}"

BACKUP_DIR="${BACKUP_DIR:-/backup}"
UPLOAD_DIR="${UPLOAD_DIR:-/uploads}"
LOG="$BACKUP_DIR/backup.log"
HB="$BACKUP_DIR/.scheduler-heartbeat"
STATUS="$BACKUP_DIR/status.json"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
START_AT=$(date '+%F %T')

mkdir -p "$BACKUP_DIR" /var/log 2>/dev/null || true

log() {
  local msg="[$(date '+%F %T')] $*"
  echo "$msg"
  echo "$msg" >> "$LOG" 2>/dev/null || true
}

# JSON 字符串转义（日志/报错信息里出现引号、反斜杠时不会破坏 JSON）
json_escape() {
  printf '%s' "${1:-}" | tr '\n\r\t' '   ' | sed 's/\\/\\\\/g; s/"/\\"/g' | cut -c1-800
}

is_true() { if eval "$1" >/dev/null 2>&1; then echo true; else echo false; fi; }

mysqldump_version() { mysqldump --version 2>/dev/null | head -1; }

# 数据库连通性探测：返回最后一行（成功时为 "mysqld is alive"）
db_ping() {
  MYSQL_PWD="${DB_PASSWORD:-}" mysqladmin --host="${DB_HOST:-mysql}" \
    --port="${DB_PORT:-3306}" --user="${DB_USER:-root}" --connect-timeout=5 ping 2>&1 | tail -1
}

write_status() {
  local ping ok
  ping=$(db_ping)
  case "$ping" in *alive*) ok=true ;; *) ok=false ;; esac
  cat > "$STATUS.tmp" <<EOF
{
  "at": "$(date '+%F %T')",
  "started_at": "$START_AT",
  "pid": $$,
  "host": "$(json_escape "${DB_HOST:-}")",
  "port": "$(json_escape "${DB_PORT:-3306}")",
  "database": "$(json_escape "${DB_NAME:-}")",
  "db_user": "$(json_escape "${DB_USER:-}")",
  "mysqldump": "$(json_escape "$(mysqldump_version)")",
  "backup_dir": "$(json_escape "$BACKUP_DIR")",
  "backup_dir_writable": $(is_true "[ -w '$BACKUP_DIR' ]"),
  "upload_dir_present": $(is_true "[ -d '$UPLOAD_DIR' ]"),
  "db_reachable": $ok,
  "db_ping": "$(json_escape "$ping")",
  "schedule": { "db": "$DB_HM", "files": "$FILE_HM" },
  "last_scheduled": "$LAST_DB|$LAST_FILES"
}
EOF
  mv -f "$STATUS.tmp" "$STATUS" 2>/dev/null || cp -f "$STATUS.tmp" "$STATUS" 2>/dev/null || true
}

# "0 2" -> "02:00"（分 时）
norm_time() {
  local m h
  m=$(echo "${1:-0 2}" | awk '{print $1}')
  h=$(echo "${1:-0 2}" | awk '{print $2}')
  printf '%02d:%02d' "$((10#${h:-0}))" "$((10#${m:-0}))"
}

DB_HM=$(norm_time "${DB_BACKUP_TIME:-0 2}")
FILE_HM=$(norm_time "${FILE_BACKUP_TIME:-40 2}")
LAST_DB=""
LAST_FILES=""

log "==================== scheduler starting ===================="
log "target      : ${DB_USER:-?}@${DB_HOST:-?}:${DB_PORT:-3306}/${DB_NAME:-?}"
log "mysqldump   : $(mysqldump_version)"
log "backup dir  : $BACKUP_DIR (writable=$(if [ -w "$BACKUP_DIR" ]; then echo yes; else echo NO; fi))"
log "upload dir  : $UPLOAD_DIR (present=$(if [ -d "$UPLOAD_DIR" ]; then echo yes; else echo NO; fi))"
log "schedule    : db=$DB_HM files=$FILE_HM retention=${RETENTION_DAYS:-30}d"
log "db ping     : $(db_ping)"

write_status

iter=0
while true; do
  date '+%F %T' > "$HB" 2>/dev/null || true

  # 1) 响应 Web 端“立即备份”
  for type in db files; do
    T="$BACKUP_DIR/.trigger-$type"
    if [ -f "$T" ]; then
      rm -f "$T"
      log "manual trigger -> $type"
      if "$SCRIPT_DIR/backup-$type.sh" >>"$LOG" 2>&1; then
        log "manual $type backup OK"
      else
        log "manual $type backup FAILED (see error-$type.json)"
      fi
      write_status
    fi
  done

  # 2) 定时备份
  now_hm=$(date +%H:%M)
  today=$(date +%F)
  if [ "$now_hm" = "$DB_HM" ] && [ "$LAST_DB" != "$today" ]; then
    LAST_DB="$today"
    log "scheduled trigger -> db"
    "$SCRIPT_DIR/backup-db.sh" >>"$LOG" 2>&1 && log "scheduled db OK" || log "scheduled db FAILED"
    write_status
  fi
  if [ "$now_hm" = "$FILE_HM" ] && [ "$LAST_FILES" != "$today" ]; then
    LAST_FILES="$today"
    log "scheduled trigger -> files"
    "$SCRIPT_DIR/backup-files.sh" >>"$LOG" 2>&1 && log "scheduled files OK" || log "scheduled files FAILED"
    write_status
  fi

  # 3) 每分钟刷新自检状态 + 日志截断
  iter=$((iter + 1))
  if [ $((iter % 4)) -eq 0 ]; then
    write_status
    if [ -f "$LOG" ] && [ "$(stat -c%s "$LOG" 2>/dev/null || echo 0)" -gt 5242880 ]; then
      tail -c 1000000 "$LOG" > "$LOG.tmp" 2>/dev/null && mv -f "$LOG.tmp" "$LOG"
    fi
  fi

  sleep 15
done
