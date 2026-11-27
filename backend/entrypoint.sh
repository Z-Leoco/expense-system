#!/bin/sh
# 后端容器入口：修正宿主机挂载目录属主后以 node 用户运行
# 宿主机 ./data/uploads、./data/backups 通常属主为 root，
# 容器内 node 用户（uid 1000）默认无权写入，会导致发票上传 EACCES / 手动备份 502。
set -e

# 上传目录需递归修正（含按年月创建的历史子目录）
chown -R node:node /app/uploads 2>/dev/null || true
# 备份目录只需目录本身可写（用于写"手动备份触发文件"），
# 不递归修改，避免把 root 属主的备份档案全部改属主
chown node:node /backup 2>/dev/null || true
chmod u+rwx /backup 2>/dev/null || true

# 自检：以 node 身份能否写目录，异常时打印明确告警（便于 docker logs 定位）
if ! su-exec node sh -c 'touch /app/uploads/.write-test 2>/dev/null && rm -f /app/uploads/.write-test'; then
  echo "[entrypoint] WARN: /app/uploads 不可写，请检查宿主机 data/uploads 权限"
fi
if ! su-exec node sh -c 'touch /backup/.write-test 2>/dev/null && rm -f /backup/.write-test'; then
  echo "[entrypoint] WARN: /backup 不可写，手动备份触发将失败"
fi

exec su-exec node node src/index.js
