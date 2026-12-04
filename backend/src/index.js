const express = require('express');
// Express 4 不会捕获 async 路由抛出的异常（会导致进程崩溃/请求悬挂，表现为 502），
// 该补丁让所有异步异常统一进入错误处理中间件，返回 500 JSON
require('express-async-errors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { migrate } = require('./migrate');
const { seed } = require('./services/seed');

const app = express();
app.disable('x-powered-by');
// 前端 nginx 是唯一反向代理；信任其 X-Forwarded-For，避免限流中间件校验报错。
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '2mb' }));

// API 全局限流（宽松，防滥用；登录接口另有严格限流）
app.use('/api', rateLimit({
  windowMs: 60 * 1000, max: 600,
  standardHeaders: true, legacyHeaders: false,
  message: { error: '请求过于频繁，请稍后再试' }
}));

app.get('/api/health', (req, res) => res.json({
  ok: true, ts: Date.now(), approvalFlow: 'self-skip-runtime-v3',
  flowMatching: 'department-amount-hr-v2', workflow: 'configurable-finance-nodes-v1', branchFinance: 'branch-isolation-v1', paymentSheet: 'payment-sheet-png-v2',
  securityHardening: 'sec-v1'
}));

app.use('/api/auth', require('./routes/auth'));
app.use('/api/applications', require('./routes/applications'));
app.use('/api/expense', require('./routes/expense'));
app.use('/api/approvals', require('./routes/approvals-v2'));
app.use('/api/invoices', require('./routes/invoices'));
app.use('/api/files', require('./routes/files'));
app.use('/api/finance', require('./routes/finance'));
app.use('/api/admin', require('./routes/admin-v2'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/backups', require('./routes/backups'));

// 统一错误处理
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: `文件超过大小限制（${config.maxUploadMb}MB）` });
  }
  console.error('[error]', err);
  res.status(500).json({ error: '服务器内部错误：' + (err.message || '') });
});

// 未捕获异常先记录日志（配合容器 restart 策略保证可用性，避免无声崩溃表现为 502）
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));

async function waitForDb(retries = 30) {
  const { pool } = require('./db');
  for (let i = 0; i < retries; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (e) {
      console.log(`等待数据库就绪... (${i + 1}/${retries})`);
      await new Promise(r => setTimeout(r, 3000));
    }
  }
  throw new Error('数据库连接失败');
}

(async () => {
  await waitForDb();
  await migrate();
  await seed();
  app.listen(config.port, () => console.log(`backend listening on :${config.port}`));
})().catch(e => {
  console.error('启动失败:', e);
  process.exit(1);
});
