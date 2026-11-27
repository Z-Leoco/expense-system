const express = require('express');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { authRequired, requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');

const router = express.Router();
router.use(authRequired, requireRole('admin'));

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function readManifest(type) {
  // 每次备份生成一份 manifest，另维护 latest-<type>.json 指针
  return readJson(path.join(config.backupDir, `latest-${type}.json`));
}

function readHistory() {
  const dir = config.backupDir;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json') && f.startsWith('manifest-'))
    .map(f => readJson(path.join(dir, f)))
    .filter(Boolean)
    .sort((a, b) => (b.finished_at || '').localeCompare(a.finished_at || ''))
    .slice(0, 60);
}

// 实际备份文件列表（直接读磁盘，能发现"空文件/假备份"）
function readArchives() {
  const dir = config.backupDir;
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/^(db-.*\.sql\.gz|files-.*\.tar\.gz)$/.test(name)) continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      out.push({
        name,
        size: st.size,
        mtime: st.mtime.toISOString(),
        type: name.startsWith('db-') ? 'db' : 'files',
        valid: st.size > 500
      });
    } catch { /* ignore */ }
  }
  return out.sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 40);
}

function readScheduler() {
  const hb = path.join(config.backupDir, '.scheduler-heartbeat');
  try {
    const st = fs.statSync(hb);
    const age = Math.round((Date.now() - st.mtimeMs) / 1000);
    return { alive: age < 120, heartbeat_at: st.mtime.toISOString(), age_seconds: age };
  } catch {
    return { alive: false, heartbeat_at: null, age_seconds: null };
  }
}

// 备份容器启动自检写入的 status.json（mysqldump 版本、目录可写、库连通性等）
function readSchedulerInfo() {
  return readJson(path.join(config.backupDir, 'status.json'));
}

// 备份容器日志尾部，Web 端直接展示，排障时无需再进容器
function readLogTail(lines = 60) {
  const p = path.join(config.backupDir, 'backup.log');
  try {
    const all = fs.readFileSync(p, 'utf8').split('\n').filter(l => l.trim());
    return all.slice(-lines);
  } catch {
    return [];
  }
}

// 备份状态监控 + 历史记录
router.get('/status', async (req, res) => {
  res.json({
    db: readManifest('db'),
    files: readManifest('files'),
    errors: {
      db: readJson(path.join(config.backupDir, 'error-db.json')),
      files: readJson(path.join(config.backupDir, 'error-files.json'))
    },
    scheduler: { ...readScheduler(), info: readSchedulerInfo(), log: readLogTail(60) },
    dir: config.backupDir,
    pending: {
      db: fs.existsSync(path.join(config.backupDir, '.trigger-db')),
      files: fs.existsSync(path.join(config.backupDir, '.trigger-files'))
    },
    archives: readArchives(),
    history: readHistory()
  });
});

// 手动触发备份：写入触发文件，备份容器每分钟检查并执行
router.post('/trigger', async (req, res) => {
  const type = ['db', 'files'].includes(req.body?.type) ? req.body.type : null;
  if (!type) return res.status(400).json({ error: 'type 必须是 db 或 files' });
  if (!fs.existsSync(config.backupDir)) {
    return res.status(500).json({ error: `备份目录 ${config.backupDir} 不存在，请检查 docker-compose 卷挂载` });
  }
  try {
    fs.writeFileSync(path.join(config.backupDir, `.trigger-${type}`), new Date().toISOString());
  } catch (e) {
    return res.status(500).json({ error: '无法创建备份触发文件：' + e.message + '（请检查 data/backups 目录权限）' });
  }
  const sched = readScheduler();
  await audit(req, 'trigger_backup', 'backup', type, { scheduler_alive: sched.alive });
  res.json({
    ok: true,
    message: sched.alive
      ? '已触发，备份任务将在 15 秒内开始执行'
      : '已触发，但备份容器没有心跳（调度未运行）。请在服务器执行 docker compose ps 查看 expense-backup 状态，'
        + '或直接执行 docker compose exec backup /opt/backup/backup-db.sh 手动备份',
    scheduler_alive: sched.alive
  });
});

// 清空失败提示（问题修复后可手动消除告警）
router.post('/clear-error', async (req, res) => {
  const type = req.body?.type === 'files' ? 'files' : 'db';
  fs.promises.unlink(path.join(config.backupDir, `error-${type}.json`)).catch(() => {});
  res.json({ ok: true });
});

module.exports = router;
