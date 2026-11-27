#!/bin/bash
# 公共函数：写清单、完整性校验、保留策略、NAS 同步、失败原因落盘

BK_DIR="${BACKUP_DIR:-/backup}"
BK_LOG="$BK_DIR/backup.log"

now_str() { date '+%Y-%m-%d %H:%M:%S'; }
ts() { date '+%Y%m%d-%H%M%S'; }

# 失败原因写入 /backup/error-<type>.json，Web 端"备份与恢复"页会直接展示
# 用 write_error <type> <message>
write_error() {
  local type="$1" msg
  msg=$(printf '%s' "$2" | tr '\n\r' '  ' | sed 's/\\/\\\\/g; s/"/\\"/g' | cut -c1-1000)
  printf '{"type":"%s","message":"%s","at":"%s"}\n' "$type" "$msg" "$(now_str)" > "$BK_DIR/error-$type.json" 2>/dev/null || true
}

clear_error() { rm -f "$BK_DIR/error-$1.json" 2>/dev/null || true; }

# write_manifest <type> <archive_path>
# 生成 manifest-<type>-<ts>.json、latest-<type>.json、.sha256 校验文件
write_manifest() {
  local type="$1" archive="$2"
  local base sha size verified nas_synced
  base=$(basename "$archive")
  sha=$(sha256sum "$archive" | awk '{print $1}')
  echo "$sha  $base" > "$archive.sha256"
  size=$(stat -c%s "$archive")
  # 完整性校验
  if (cd "$(dirname "$archive")" && sha256sum -c "$base.sha256" >/dev/null 2>&1); then
    verified=true
  else
    verified=false
  fi
  nas_synced=false
  if sync_to_nas "$archive"; then nas_synced=true; fi

  local m="$BK_DIR/manifest-$type-$(ts).json"
  cat > "$m" <<EOF
{
  "type": "$type",
  "file": "$base",
  "path": "$archive",
  "size": $size,
  "sha256": "$sha",
  "verified": $verified,
  "nas_synced": $nas_synced,
  "finished_at": "$(now_str)"
}
EOF
  cp "$m" "$BK_DIR/latest-$type.json"
  clear_error "$type"
  echo "[$(now_str)] $type backup done: $base ($size bytes, verified=$verified, nas=$nas_synced)"
}

# sync_to_nas <file>：rsync 到 NAS_TARGET（ssh 路径或本地已挂载路径），未配置则跳过
sync_to_nas() {
  local file="$1"
  [ -z "${NAS_TARGET:-}" ] && return 1
  local ssh_opts=()
  if [ -n "${NAS_SSH_KEY:-}" ] && [ -f "${NAS_SSH_KEY}" ]; then
    ssh_opts=(-e "ssh -i $NAS_SSH_KEY -o StrictHostKeyChecking=no")
  fi
  if rsync -az "${ssh_opts[@]}" "$file" "$file.sha256" "$NAS_TARGET/" 2>>"$BK_LOG"; then
    echo "[$(now_str)] synced to NAS: $(basename "$file")"
    return 0
  fi
  echo "[$(now_str)] NAS sync FAILED: $(basename "$file")" >&2
  return 1
}

# apply_retention <pattern>：删除超过 RETENTION_DAYS 天的旧备份及清单
apply_retention() {
  local pattern="$1" days="${RETENTION_DAYS:-30}"
  find "$BK_DIR" -maxdepth 1 -name "$pattern" -mtime +"$days" -print -delete
}
