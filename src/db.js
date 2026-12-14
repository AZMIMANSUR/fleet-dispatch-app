const { Pool, types } = require('pg');

// NUMERIC -> Number, DATE tetap string (YYYY-MM-DD) supaya tidak bergeser zona waktu
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
types.setTypeParser(20, (v) => (v === null ? null : Number(v))); // BIGINT / COUNT
types.setTypeParser(1082, (v) => v);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://fleet:fleet@localhost:5432/fleet',
  max: Number(process.env.DB_POOL_MAX || 10),
  options: `-c timezone=${process.env.TZ || 'Asia/Jakarta'}`
});

async function query(text, params) {
  return pool.query(text, params);
}

async function one(text, params) {
  const r = await pool.query(text, params);
  return r.rows[0] || null;
}

async function many(text, params) {
  const r = await pool.query(text, params);
  return r.rows;
}

// Jalankan fn(client) di dalam transaksi
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const helpers = {
      query: (t, p) => client.query(t, p),
      one: async (t, p) => (await client.query(t, p)).rows[0] || null,
      many: async (t, p) => (await client.query(t, p)).rows
    };
    const result = await fn(helpers);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Nomor dokumen berurutan per prefix, aman dari balapan lewat advisory lock
async function nextNumber(t, table, column, prefix, width = 3) {
  await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [table + ':' + prefix]);
  const r = await t.one(
    `SELECT COUNT(*)::int AS n FROM ${table} WHERE ${column} LIKE $1`,
    [prefix + '%']
  );
  return prefix + String(r.n + 1).padStart(width, '0');
}

module.exports = { pool, query, one, many, tx, nextNumber };
