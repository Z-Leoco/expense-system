# 备份容器基于 mysql:8.4 官方镜像，内置与服务器完全兼容的 mysqldump。
# （Alpine 的 mariadb-client 无法处理 MySQL 8.4 的 caching_sha2_password 认证）
FROM mysql:8.4

# 只安装备份必需的归档/同步工具。
# 注意：不再安装 cron。最小化镜像里 cronie 缺少 PAM 配置，任务会静默不执行，
# 调度完全由 entrypoint.sh 的 bash 循环承担，行为确定且可观测。
RUN (microdnf install -y rsync openssh-clients tar gzip findutils tzdata util-linux \
     || yum install -y rsync openssh-clients tar gzip findutils tzdata util-linux \
     || echo "[warn] some optional packages missing"); \
    (microdnf clean all || yum clean all || true)

WORKDIR /opt/backup
COPY entrypoint.sh backup-db.sh backup-files.sh common.sh ./
RUN chmod +x /opt/backup/*.sh

# 必须显式覆盖 mysql 官方镜像的 docker-entrypoint.sh，
# 否则 CMD 会被当作参数交给 mysql 的入口脚本，调度器不会启动
ENTRYPOINT ["/opt/backup/entrypoint.sh"]
