// Pekerjaan berkala (cukup satu instance aplikasi yang menjalankannya; set JOBS=0 di instance lain)
const db = require('../db');
const kontrak = require('./kontrak');
const f = require('../lib/format');
const audit = require('../lib/audit');

async function blockExpiredDocs() {
  // unit dengan dokumen mati -> diblokir; dokumen sudah diperpanjang -> siap lagi
  await db.query(`UPDATE unit u SET status='diblokir' WHERE status IN ('siap') AND EXISTS (
      SELECT 1 FROM dokumen_unit d WHERE d.unit_id=u.id AND d.berlaku_sampai < CURRENT_DATE)`);
  await db.query(`UPDATE unit u SET status='siap' WHERE status='diblokir' AND NOT EXISTS (
      SELECT 1 FROM dokumen_unit d WHERE d.unit_id=u.id AND d.berlaku_sampai < CURRENT_DATE)`);
}

async function expireSessions() {
  await db.query(`UPDATE sesi_login SET status='kedaluwarsa', berakhir=now()
     WHERE status='aktif' AND aktivitas_terakhir < now() - ((SELECT nilai FROM kebijakan_keamanan WHERE kunci='sesi_timeout_menit') || ' minutes')::interval`);
  await db.query("UPDATE pengguna_akses SET status='aktif', gagal_login=0, terkunci_sampai=NULL WHERE status='terkunci' AND terkunci_sampai < now()");
}

async function dedicatedOrders() {
  // order H-1: jalankan setelah jam 10 untuk tanggal besok
  if (new Date().getHours() < 10) return;
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  const made = await kontrak.generateForDate(f.isoDate(tomorrow));
  for (const o of made) await audit.log(null, { aksi: 'buat', modul: 'ORDER', entitas: 'orders', entitasId: o.id, keterangan: 'Order dedicated otomatis ' + o.no_order });
}

async function runAll() {
  for (const job of [blockExpiredDocs, expireSessions, dedicatedOrders]) {
    try { await job(); } catch (e) { console.error('[jobs]', job.name, e.message); }
  }
}

function start() {
  if (process.env.JOBS === '0') return;
  runAll();
  setInterval(runAll, 15 * 60000).unref();
}

module.exports = { start, runAll, blockExpiredDocs };
