// Kebijakan keamanan dari tabel kebijakan_keamanan (di-cache 60 detik)
const db = require('../db');

const DEFAULTS = {
  password_min_panjang: 10,
  password_kedaluwarsa_hari: 90,
  riwayat_password_jumlah: 5,
  gagal_login_maks: 5,
  kunci_menit: 15,
  mfa_wajib: 1,
  sesi_timeout_menit: 30,
  ingat_perangkat_hari: 30,
  otp_berlaku_menit: 5,
  audit_retensi_hari: 730
};

let cache = null;
let cachedAt = 0;

async function get() {
  if (cache && Date.now() - cachedAt < 60000) return cache;
  const rows = await db.many('SELECT kunci, nilai FROM kebijakan_keamanan');
  const p = { ...DEFAULTS };
  rows.forEach((r) => { p[r.kunci] = isNaN(Number(r.nilai)) ? r.nilai : Number(r.nilai); });
  cache = p;
  cachedAt = Date.now();
  return p;
}

function invalidate() { cache = null; }

module.exports = { get, invalidate, DEFAULTS };
