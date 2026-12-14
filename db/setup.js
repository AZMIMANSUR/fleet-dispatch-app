// Dipakai container: buat skema bila belum ada, lalu isi data contoh bila SEED_DEMO=1 dan tabel pengguna masih kosong.
require('dotenv').config();
const { execFileSync } = require('child_process');
const path = require('path');
const { Pool } = require('pg');

(async () => {
  execFileSync(process.execPath, [path.join(__dirname, 'migrate.js')], { stdio: 'inherit' });
  if (process.env.SEED_DEMO !== '1') return;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const r = await pool.query('SELECT COUNT(*)::int n FROM pengguna_akses');
  await pool.end();
  if (r.rows[0].n === 0) execFileSync(process.execPath, [path.join(__dirname, 'seed.js')], { stdio: 'inherit' });
})().catch((e) => { console.error(e); process.exit(1); });
