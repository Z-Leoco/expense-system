const { query } = require('../db');

// 取可信代理计算出的客户端 IP，不再直接使用可伪造的 X-Forwarded-For 第一段
function clientIp(req) {
  return (req.ip || req.socket?.remoteAddress || '').toString();
}

// 审计日志：记录谁在什么时间对什么对象做了什么操作（非事务场景）
async function audit(req, action, entityType, entityId, detail) {
  try {
    const ip = clientIp(req);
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

// 事务内审计：日志与业务写入同一事务，失败直接抛出并回滚，杜绝"业务成功但无审计"。
async function auditTx(conn, req, action, entityType, entityId, detail) {
  await conn.query(
    'INSERT INTO audit_logs(user_id, user_name, action, entity_type, entity_id, detail, ip) VALUES(?,?,?,?,?,?,?)',
    [
      req.user ? req.user.id : null,
      req.user ? req.user.name : '',
      action,
      entityType,
      String(entityId == null ? '' : entityId),
      typeof detail === 'string' ? detail : JSON.stringify(detail || {}),
      clientIp(req)
    ]
  );
}

module.exports = { audit, auditTx, clientIp };
