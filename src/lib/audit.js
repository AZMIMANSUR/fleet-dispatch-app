const db = require('../db');

// Catat aksi ke log_audit. req boleh null (proses sistem).
async function log(req, { aksi, modul, entitas, entitasId, keterangan, lama, baru }, t = db) {
  const user = req && req.user;
  let modulId = null;
  if (modul) {
    const m = await t.one('SELECT id FROM modul WHERE kode = $1', [modul]);
    modulId = m ? m.id : null;
  }
  await t.query(
    `INSERT INTO log_audit (aktor_jenis, aktor_id, sesi_id, aksi, modul_id, entitas, entitas_id, keterangan, data_lama, data_baru, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      user ? 'pengguna' : 'sistem',
      user ? user.id : null,
      req && req.session ? req.session.sesiId || null : null,
      aksi,
      modulId,
      entitas || null,
      entitasId || null,
      keterangan || null,
      lama ? JSON.stringify(lama) : null,
      baru ? JSON.stringify(baru) : null,
      req ? req.ip : null
    ]
  );
}

module.exports = { log };
