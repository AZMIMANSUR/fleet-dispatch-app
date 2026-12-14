const express = require('express');
const db = require('../db');
const audit = require('../lib/audit');
const f = require('../lib/format');
const { h, fail, num, str } = require('../lib/http');
const { can, assertPool } = require('../middleware/auth');

const router = express.Router();

router.get('/', can('SERVIS'), h(async (req, res) => {
  const units = await db.many(
    `SELECT u.*, p.kode AS pool_kode,
       ((u.odometer / u.interval_servis_km) + 1) * u.interval_servis_km AS batas,
       (SELECT COALESCE(json_agg(json_build_object('no', t.no_trip, 'tgl', t.tanggal, 'km', t.km_rencana) ORDER BY t.tanggal), '[]')
          FROM trip t WHERE t.unit_id=u.id AND t.status IN ('direncanakan','teralokasi')) AS jadwal,
       (SELECT row_to_json(w) FROM (SELECT id, no_wo, jenis_servis, status, jadwal FROM work_order WHERE unit_id=u.id AND status IN ('dijadwalkan','di_bengkel') ORDER BY jadwal LIMIT 1) w) AS wo
       FROM unit u JOIN pool p ON p.id=u.pool_id WHERE u.pool_id = ANY($1) ORDER BY p.kode, u.no_polisi`, [req.poolIds]);
  units.forEach((u) => {
    u.sisa = u.batas - u.odometer;
    let km = 0; u.lewatDi = null;
    for (const t of u.jadwal) { km += Number(t.km); if (!u.lewatDi && km > u.sisa) u.lewatDi = t; }
    u.kmJadwal = km;
    u.proyeksi = u.status === 'servis' ? 'servis' : u.lewatDi ? 'lewat' : u.sisa < 1500 ? 'mendekati' : 'aman';
  });
  const order = { lewat: 0, mendekati: 1, servis: 2, aman: 3 };
  units.sort((a, b) => order[a.proyeksi] - order[b.proyeksi] || a.sisa - b.sisa);
  const wos = await db.many(
    `SELECT w.*, u.no_polisi, p.kode AS pool_kode FROM work_order w JOIN unit u ON u.id=w.unit_id JOIN pool p ON p.id=u.pool_id
      WHERE u.pool_id = ANY($1) ORDER BY (w.status IN ('dijadwalkan','di_bengkel')) DESC, w.jadwal DESC LIMIT 60`, [req.poolIds]);
  res.render('service', { title: 'Servis armada', units, wos, today: f.isoDate(new Date()) });
}));

router.post('/wo', can('SERVIS', 'buat'), h(async (req, res) => {
  const u = await db.one('SELECT u.*, p.kode AS pool_kode FROM unit u JOIN pool p ON p.id=u.pool_id WHERE u.id=$1', [req.body.unit_id]);
  if (!u) throw fail(400, 'Pilih unit.');
  assertPool(req, u.pool_id);
  if (!str(req.body.jenis_servis)) throw fail(400, 'Isi jenis servis.');
  const wo = await db.tx(async (t) => {
    const no = await db.nextNumber(t, 'work_order', 'no_wo', `WO-${u.pool_kode}-${f.isoDate(new Date()).slice(2, 7).replace('-', '')}-`);
    return t.one(`INSERT INTO work_order (no_wo, unit_id, jenis_servis, km_jatuh_tempo, jadwal, bengkel) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [no, u.id, str(req.body.jenis_servis), num(req.body.km_jatuh_tempo), req.body.jadwal, str(req.body.bengkel)]);
  });
  await audit.log(req, { aksi: 'buat', modul: 'SERVIS', entitas: 'work_order', entitasId: wo.id, keterangan: `${wo.no_wo} ${u.no_polisi}` });
  req.flash('ok', `${wo.no_wo} dijadwalkan untuk ${u.no_polisi}.`);
  res.redirect('/servis');
}));

router.post('/wo/:id/:aksi', can('SERVIS', 'ubah'), h(async (req, res) => {
  const wo = await db.one('SELECT w.*, u.pool_id, u.no_polisi FROM work_order w JOIN unit u ON u.id=w.unit_id WHERE w.id=$1', [req.params.id]);
  if (!wo) throw fail(404, 'Work order tidak ditemukan.');
  assertPool(req, wo.pool_id);
  const aksi = req.params.aksi;
  await db.tx(async (t) => {
    if (aksi === 'mulai') {
      if (wo.status !== 'dijadwalkan') throw fail(400, 'Work order tidak dalam status dijadwalkan.');
      const busy = await t.one("SELECT id FROM trip WHERE unit_id=$1 AND status='berangkat'", [wo.unit_id]);
      if (busy) throw fail(400, 'Unit sedang jalan. Mulai servis setelah unit kembali.');
      await t.query("UPDATE work_order SET status='di_bengkel' WHERE id=$1", [wo.id]);
      await t.query("UPDATE unit SET status='servis' WHERE id=$1", [wo.unit_id]);
    } else if (aksi === 'selesai') {
      if (wo.status !== 'di_bengkel') throw fail(400, 'Hanya work order di bengkel yang bisa diselesaikan.');
      await t.query("UPDATE work_order SET status='selesai', biaya=$2 WHERE id=$1", [wo.id, num(req.body.biaya)]);
      const other = await t.one("SELECT id FROM work_order WHERE unit_id=$1 AND status='di_bengkel' AND id<>$2", [wo.unit_id, wo.id]);
      if (!other) await t.query("UPDATE unit SET status='siap' WHERE id=$1 AND status='servis'", [wo.unit_id]);
    } else if (aksi === 'batal') {
      if (!['dijadwalkan', 'di_bengkel'].includes(wo.status)) throw fail(400, 'Work order sudah selesai.');
      await t.query("UPDATE work_order SET status='batal' WHERE id=$1", [wo.id]);
      if (wo.status === 'di_bengkel') await t.query("UPDATE unit SET status='siap' WHERE id=$1 AND status='servis'", [wo.unit_id]);
    } else throw fail(400, 'Aksi tidak dikenal.');
  });
  await audit.log(req, { aksi: 'ubah', modul: 'SERVIS', entitas: 'work_order', entitasId: wo.id, keterangan: `${wo.no_wo} ${aksi}` });
  req.flash('ok', `${wo.no_wo}: ${aksi === 'mulai' ? 'unit masuk bengkel' : aksi === 'selesai' ? 'selesai, unit siap jalan' : 'dibatalkan'}.`);
  res.redirect('/servis');
}));

module.exports = router;
