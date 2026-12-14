const express = require('express');
const db = require('../db');
const { h } = require('../lib/http');
const { can } = require('../middleware/auth');

const router = express.Router();

router.get('/', can('ALOKASI'), h(async (req, res) => {
  const rows = await db.many(
    `SELECT t.*, r.kode AS rute_kode, r.jenis_kendaraan, p.kode AS pool_kode, u.no_polisi, d.nama AS pengemudi,
       (SELECT COUNT(*)::int FROM trip_stop ts WHERE ts.trip_id=t.id) AS stops,
       (SELECT COALESCE(SUM(od.berat_kg),0) FROM trip_stop ts JOIN order_drop od ON od.id=ts.order_drop_id WHERE ts.trip_id=t.id) AS berat,
       (SELECT n.status FROM notifikasi_wa n WHERE n.trip_id=t.id AND n.jenis IN ('penugasan','revisi') ORDER BY n.id DESC LIMIT 1) AS wa_status
       FROM trip t JOIN rute r ON r.id=t.rute_id JOIN pool p ON p.id=t.pool_id
       LEFT JOIN unit u ON u.id=t.unit_id LEFT JOIN pengemudi d ON d.id=t.pengemudi_id
      WHERE t.pool_id = ANY($1) AND t.status IN ('direncanakan','teralokasi')
      ORDER BY t.status='teralokasi', t.tanggal, t.no_trip`, [req.poolIds]);
  const units = await db.many(`SELECT status, COUNT(*)::int n FROM unit WHERE pool_id = ANY($1) GROUP BY status`, [req.poolIds]);
  const drivers = await db.one(
    `SELECT COUNT(*)::int total, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM trip t WHERE t.pengemudi_id=d.id AND t.tanggal=CURRENT_DATE AND t.status IN ('teralokasi','berangkat')))::int bertugas
       FROM pengemudi d WHERE d.pool_id = ANY($1) AND d.status='aktif'`, [req.poolIds]);
  res.render('allocation', { title: 'Alokasi unit & pengemudi', rows, units, drivers });
}));

module.exports = router;
