const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');

async function authRequired(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    // 文件下载等场景允许通过 ?token= 传递（仅限 GET 请求）
    const token = header.startsWith('Bearer ') ? header.slice(7)
      : (req.method === 'GET' && req.query.token ? String(req.query.token) : null);
    if (!token) return res.status(401).json({ error: '未登录或登录已过期' });
    const payload = jwt.verify(token, config.jwtSecret);
    const rows = await query(
      'SELECT u.id, u.username, u.name, u.department_id, u.status FROM users u WHERE u.id = ?',
      [payload.uid]
    );
    if (!rows.length || rows[0].status !== 1) return res.status(401).json({ error: '账号不存在或已停用' });
    const roles = await query('SELECT role FROM user_roles WHERE user_id = ?', [payload.uid]);
    req.user = { ...rows[0], roles: roles.map(r => r.role) };
    next();
  } catch (e) {
    return res.status(401).json({ error: '登录状态无效' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: '未登录' });
    if (req.user.roles.includes('admin')) return next();
    if (roles.some(r => req.user.roles.includes(r))) return next();
    return res.status(403).json({ error: '无权访问该功能' });
  };
}

module.exports = { authRequired, requireRole };
