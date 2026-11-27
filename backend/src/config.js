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
  jwtSecret: process.env.JWT_SECRET || 'dev-insecure-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  adminPassword: process.env.ADMIN_PASSWORD || 'Admin@123',
  uploadDir: process.env.UPLOAD_DIR || '/app/uploads',
  backupDir: process.env.BACKUP_DIR || '/backup',
  maxUploadMb: parseInt(process.env.MAX_UPLOAD_MB || '50', 10),
  ocr: {
    provider: process.env.OCR_PROVIDER || 'none',
    apiUrl: process.env.OCR_API_URL || '',
    apiKey: process.env.OCR_API_KEY || ''
  }
};
