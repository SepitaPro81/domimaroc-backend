const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' 
    ? { rejectUnauthorized: false } 
    : false,
});

const query = (text, params) => pool.query(text, params);

const withTransaction = async (callback) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

const paginate = (page = 1, limit = 20) => {
  const p = Math.max(1, parseInt(page));
  const l = Math.min(100, Math.max(1, parseInt(limit)));
  return { limit: l, offset: (p - 1) * l, page: p };
};

const auditLog = async (userId, action, tableName, recordId, oldData, newData) => {
  try {
    await query(
      `INSERT INTO audit_log(user_id, action, table_name, record_id, old_data, new_data)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, action, tableName, recordId,
       oldData ? JSON.stringify(oldData) : null,
       newData ? JSON.stringify(newData) : null]
    );
  } catch (err) {
    console.error('Erreur audit log :', err.message);
  }
};

module.exports = { query, pool, withTransaction, paginate, auditLog };