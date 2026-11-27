const mysql = require('mysql2/promise');
const config = require('./config');

const pool = mysql.createPool(config.db);

async function query(sql, params) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

async function getConn() {
  return pool.getConnection();
}

// 生成单号：前缀 + 日期 + 当日序号（事务内自增计数器）
async function nextNo(prefix, conn) {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const name = `${prefix}${day}`;
  await conn.query(
    'INSERT INTO seq_counters(name, value) VALUES(?, 1) ON DUPLICATE KEY UPDATE value = value + 1',
    [name]
  );
  const [rows] = await conn.query('SELECT value FROM seq_counters WHERE name = ?', [name]);
  return `${prefix}${day}-${String(rows[0].value).padStart(4, '0')}`;
}

module.exports = { pool, query, getConn, nextNo };
