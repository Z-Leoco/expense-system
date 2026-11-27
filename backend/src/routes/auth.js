const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { query } = require('../db');
const { authRequired } = require('../middleware/auth');
const { audit } = require('../middleware/audit');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '登录尝试过于频繁，请稍后再试' }
});

router.post('/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: '请输入用户名和密码' });
  const rows = await query('SELECT * FROM users WHERE username = ?', [username]);
  if (!rows.length || !bcrypt.compareSync(password, rows[0].password_hash)) {
    return res.status(401).json({ error: '用户名或密码错误' });
  }
  if (rows[0].status !== 1) return res.status(403).json({ error: '账号已停用' });
  const roles = (await query('SELECT role FROM user_roles WHERE user_id = ?', [rows[0].id])).map(r => r.role);
  const token = jwt.sign(
    { uid: rows[0].id, ver: Number(rows[0].token_version || 0) },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
  req.user = { id: rows[0].id, name: rows[0].name };
  await audit(req, 'login', 'user', rows[0].id, { username });
  res.json({
    token,
    must_change_password: Number(rows[0].must_change_password || 0) === 1,
    user: {
      id: rows[0].id, username: rows[0].username, name: rows[0].name,
      department_id: rows[0].department_id, roles,
      must_change_password: Number(rows[0].must_change_password || 0) === 1
    }
  });
});

router.get('/me', authRequired, async (req, res) => {
  res.json({ user: req.user });
});

router.post('/change-password', authRequired, async (req, res) => {
  const { old_password, new_password } = req.body || {};
  if (!new_password || new_password.length < 8) return res.status(400).json({ error: '新密码至少 8 位' });
  const rows = await query('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!bcrypt.compareSync(old_password || '', rows[0].password_hash)) {
    return res.status(400).json({ error: '原密码错误' });
  }
  // 改密后吊销所有已签发 token，其他设备必须重新登录
  await query(
    'UPDATE users SET password_hash = ?, token_version = token_version + 1, must_change_password = 0 WHERE id = ?',
    [bcrypt.hashSync(new_password, 10), req.user.id]
  );
  await audit(req, 'change_password', 'user', req.user.id, {});
  res.json({ ok: true, relogin: true });
});

module.exports = router;
