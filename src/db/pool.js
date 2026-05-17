const { Pool } = require('pg');

const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT || '5432'),
  database: process.env.DB_NAME     || 'domimaroc',
  user:     process.env.DB_USER     || 'domimaroc_user',
  password: process.env.DB_PASSWORD || '',
  min:      parseInt(process.env.DB_POOL_MIN || '2'),
  max:      parseInt(process.env.DB_POOL_MAX || '10'),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('Erreur pool PostgreSQL inattendue :', err);
  process.exit(-1);
});

/**
 * Exécute une requête simple
 */
const query = (text, params) => pool.query(text, params);

/**
 * Transaction helper
 * Usage: await withTransaction(async (client) => { ... })
 */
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

/**
 * Pagination helper
 */
const paginate = (page = 1, limit = 20) => {
  const p = Math.max(1, parseInt(page));
  const l = Math.min(100, Math.max(1, parseInt(limit)));
  return { limit: l, offset: (p - 1) * l, page: p };
};

/**
 * Enregistre dans l'audit log
 */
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
