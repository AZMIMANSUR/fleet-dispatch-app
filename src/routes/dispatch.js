const express = require('express');
const db = require('../db');
const tripSvc = require('../services/trip');
const { h } = require('../lib/http');
const { can } = require('../middleware/auth');

const router = express.Router();

router.get('/', can('DISPATCH'), h(async (req, res) => {
  const trips = await db.many(
    `SELECT t.id FROM trip t WHERE t.pool_id = ANY($1) AND t.status='teralokasi' ORDER BY t.tanggal, t.no_trip`, [req.poolIds]);
  const rows = [];
  for (const t of trips) rows.push(await tripSvc.dispatchReadiness(t.id));
  const pendingApproval = await db.many(
    `SELECT uj.*, t.no_trip, t.id AS trip_id, d.nama FROM uang_jalan uj JOIN trip t ON t.id=uj.trip_id JOIN pengemudi d ON d.id=uj.pengemudi_id
      WHERE t.pool_id = ANY($1) AND uj.status IN ('belum_cair','disetujui') ORDER BY t.tanggal`, [req.poolIds]);
  const departed = await db.many(
    `SELECT t.*, u.no_polisi, d.nama AS pengemudi FROM trip t LEFT JOIN unit u ON u.id=t.unit_id LEFT JOIN pengemudi d ON d.id=t.pengemudi_id
      WHERE t.pool_id = ANY($1) AND t.berangkat_at::date = CURRENT_DATE ORDER BY t.berangkat_at DESC`, [req.poolIds]);
  res.render('dispatch', { title: 'Dispatch & uang jalan', rows, pendingApproval, departed });
}));

module.exports = router;
