const express = require('express');
const db = require('../db');
const audit = require('../lib/audit');
const tripSvc = require('../services/trip');
const f = require('../lib/format');
const { h, fail, arr } = require('../lib/http');
const { can, assertPool } = require('../middleware/auth');

const router = express.Router();

router.get('/', can('PLANNING'), h(async (req, res) => {
  // pool kerja: pool aktif, ?pool=, atau pool pertama yang punya drop menunggu
  let poolId = req.activePool || Number(req.query.pool) || null;
  const backlog = await db.many(
    `SELECT o.pool_id, p.kode, COUNT(od.id)::int n FROM orders o JOIN order_drop od ON od.order_id=o.id JOIN pool p ON p.id=o.pool_id
      WHERE o.pool_id = ANY($1) AND o.status IN ('dikonfirmasi','masuk_trip')
        AND NOT EXISTS (SELECT 1 FROM trip_stop ts WHERE ts.order_drop_id=od.id)
      GROUP BY o.pool_id, p.kode ORDER BY p.kode`, [req.allowedPools]);
  if (!poolId) poolId = backlog.length ? backlog[0].pool_id : req.allowedPools[0];
  assertPool(req, poolId);

  const drops = await db.many(
    `SELECT od.*, o.no_order, o.jadwal_muat, o.jenis_barang, o.jenis_kendaraan, o.tipe, c.nama AS pelanggan, dp.nama_zona, dp.rute_id, r.kode AS rute_kode
       FROM order_drop od JOIN orders o ON o.id=od.order_id JOIN pelanggan c ON c.id=o.pelanggan_id
       LEFT JOIN drop_point dp ON dp.id=od.drop_point_id LEFT JOIN rute r ON r.id=dp.rute_id
      WHERE o.pool_id=$1 AND o.status IN ('dikonfirmasi','masuk_trip')
        AND NOT EXISTS (SELECT 1 FROM trip_stop ts WHERE ts.order_drop_id=od.id)
      ORDER BY o.jadwal_muat, r.kode NULLS LAST, dp.urutan_standar, od.id`, [poolId]);
  const rute = await db.many("SELECT id, kode, nama, jenis_kendaraan FROM rute WHERE pool_id=$1 AND status='aktif' ORDER BY kode", [poolId]);
  const trips = await db.many(
    `SELECT t.*, r.kode AS rute_kode, r.jenis_kendaraan,
       (SELECT COUNT(*)::int FROM trip_stop ts WHERE ts.trip_id=t.id) AS stops,
       (SELECT COALESCE(SUM(od.berat_kg),0) FROM trip_stop ts JOIN order_drop od ON od.id=ts.order_drop_id WHERE ts.trip_id=t.id) AS berat
       FROM trip t JOIN rute r ON r.id=t.rute_id
      WHERE t.pool_id=$1 AND t.status IN ('direncanakan','teralokasi') AND t.tanggal >= CURRENT_DATE - 1
      ORDER BY t.tanggal, t.no_trip`, [poolId]);
  const cap = { 'Engkel Box': 2000, 'CDD Box': 4000, 'CDD Bak': 4500, 'Fuso Box': 8000 };
  const defaultTgl = drops.length ? f.isoDate(drops[0].jadwal_muat) : f.isoDate(new Date());
  res.render('planning', { title: 'Perencanaan rute & jadwal', poolId, backlog, drops, rute, trips, cap, defaultTgl });
}));

router.post('/trip', can('PLANNING', 'buat'), h(async (req, res) => {
  const poolId = Number(req.body.pool_id);
  assertPool(req, poolId);
  const dropIds = arr(req.body.drop).map(Number);
  if (!req.body.rute_id) throw fail(400, 'Pilih rute tarif untuk trip.');
  const trip = await db.tx((t) => tripSvc.createTrip(t, { poolId, ruteId: Number(req.body.rute_id), tanggal: req.body.tanggal, dropIds }));
  await audit.log(req, { aksi: 'buat', modul: 'PLANNING', entitas: 'trip', entitasId: trip.id, keterangan: `${trip.no_trip} · ${dropIds.length} drop` });
  req.flash('ok', `${trip.no_trip} dibuat dengan ${dropIds.length} drop. Lanjutkan ke alokasi unit dan pengemudi.`);
  res.redirect('/trip/' + trip.id);
}));

module.exports = router;
