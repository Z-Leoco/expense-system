// 弱密钥/示例密钥一律拒绝启动：公开仓库中的默认值等同于没有密钥。
const WEAK_SECRETS = new Set([
  'dev-insecure-secret-change-me',
  'ChangeMe_To_A_Long_Random_Secret',
  'change-me', 'secret', 'password', 'Admin@123'
]);
const jwtSecret = String(process.env.JWT_SECRET || '');
if (jwtSecret.length < 32 || WEAK_SECRETS.has(jwtSecret)) {
  console.error('[config] 拒绝启动：请在 .env 中把 JWT_SECRET 设置为 >=32 位随机字符串（openssl rand -hex 32），且不得使用示例值');
  process.exit(1);
}

module.exports = {
  port: parseInt(process.env.PORT || '3000', 10),
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    database: process.env.DB_NAME || 'expense_db',
    user: process.env.DB_USER || 'expense',
    password: process.env.DB_PASSWORD || '',
    waitForConnections: true,
    connectionLimit: 10,
    charset: 'utf8mb4',
    // DATE/DATETIME 以字符串原样返回，避免 mysql2 时区转换导致日期偏差一天
    dateStrings: true
  },
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  // 文件下载票据：短期、仅 GET、scope=file，避免长期 JWT 出现在 URL 与日志中
  fileTicketExpiresIn: process.env.FILE_TICKET_EXPIRES_IN || '5m',
  // 首次播种 admin 密码：未设置时随机生成并只在启动日志打印一次
  adminPassword: process.env.ADMIN_PASSWORD || '',
  seedDemoUsers: process.env.SEED_DEMO_USERS === '1',
  uploadDir: process.env.UPLOAD_DIR || '/app/uploads',
  backupDir: process.env.BACKUP_DIR || '/backup',
  maxUploadMb: parseInt(process.env.MAX_UPLOAD_MB || '50', 10),
  ocr: {
    provider: process.env.OCR_PROVIDER || 'none',
    apiUrl: process.env.OCR_API_URL || '',
    apiKey: process.env.OCR_API_KEY || ''
  }
};
