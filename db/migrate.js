// Membuat skema database. Pakai --reset untuk menghapus semua tabel lebih dulu.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('../src/db');

(async () => {
  const reset = process.argv.includes('--reset');
  try {
    if (reset) {
      console.log('Menghapus skema public…');
      await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    }
    const exists = await pool.query("SELECT to_regclass('public.orders') AS t");
    if (exists.rows[0].t && !reset) {
      console.log('Skema sudah ada, dilewati. Pakai `npm run db:reset` untuk membuat ulang.');
    } else {
      const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
      await pool.query(sql);
      console.log('Skema dibuat.');
    }
    await pool.query(fs.readFileSync(path.join(__dirname, 'migrations.sql'), 'utf8'));
    console.log('Migrasi diterapkan.');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
