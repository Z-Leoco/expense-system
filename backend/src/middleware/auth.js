const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');

async function authRequired(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const fromQuery = req.method === 'GET' && req.query.token ? String(req.query.token) : null;
    const token = header.startsWith('Bearer ') ? header.slice(7) : fromQuery;
    if (!token) return res.status(401).json({ error: '未登录或登录已过期' });
    const payload = jwt.verify(token, config.jwtSecret);
    // URL 只接受短期文件下载票据，正式登录 token 不得出现在链接与日志里
    if (fromQuery && payload.scope !== 'file') {
      return res.status(401).json({ error: '下载链接已失效，请重新打开页面后再试' });
    }
    if (!fromQuery && payload.scope === 'file') {
      return res.status(401).json({ error: '下载票据不能用于接口调用' });
    }
    const rows = await query(
      'SELECT u.id, u.username, u.name, u.department_id, u.status, u.token_version, u.must_change_password FROM users u WHERE u.id = ?',
      [payload.uid]
    );
    if (!rows.length || rows[0].status !== 1) return res.status(401).json({ error: '账号不存在或已停用' });
    // 改密、停用、角色调整后旧 token 立即失效
    if (Number(payload.ver || 0) !== Number(rows[0].token_version || 0)) {
      return res.status(401).json({ error: '登录状态已失效，请重新登录' });
    }
    const roles = await query('SELECT role FROM user_roles WHERE user_id = ?', [payload.uid]);
    req.user = { ...rows[0], roles: roles.map(r => r.role) };
    next();
  } catch (e) {
    return res.status(401).json({ error: '登录状态无效' });
  }
}

// 系统管理接口：admin 始终可访问
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: '未登录' });
    if (req.user.roles.includes('admin')) return next();
    if (roles.some(r => req.user.roles.includes(r))) return next();
    return res.status(403).json({ error: '无权访问该功能' });
  };
}

// 资金/审批业务接口：必须实际持有对应岗位角色，admin 不能隐式代办。
// 仅在路由显式列出 admin 时才放行（例如财务追加发票复核允许管理员处理）。
function requireBusinessRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: '未登录' });
    if (roles.some(r => req.user.roles.includes(r))) return next();
    return res.status(403).json({ error: '该操作需要对应岗位角色，系统管理员不能代办' });
  };
}

module.exports = { authRequired, requireRole, requireBusinessRole };
