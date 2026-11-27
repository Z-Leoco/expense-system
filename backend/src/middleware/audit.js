const { query } = require('../db');

// 审计日志：记录谁在什么时间对什么对象做了什么操作
async function audit(req, action, entityType, entityId, detail) {
  try {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
    await query(
      'INSERT INTO audit_logs(user_id, user_name, action, entity_type, entity_id, detail, ip) VALUES(?,?,?,?,?,?,?)',
      [
        req.user ? req.user.id : null,
        req.user ? req.user.name : '',
        action,
        entityType,
        String(entityId == null ? '' : entityId),
        typeof detail === 'string' ? detail : JSON.stringify(detail || {}),
        ip
      ]
    );
  } catch (e) {
    console.error('audit log failed:', e.message);
  }
}

module.exports = { audit };
