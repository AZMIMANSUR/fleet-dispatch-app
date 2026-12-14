const express = require('express');
const db = require('../db');
const stats = require('../services/stats');
const f = require('../lib/format');
const { h, str } = require('../lib/http');
const { can } = require('../middleware/auth');

const router = express.Router();

const TARGET = { ontime: 95, utilisasi: 85, availability: 90, loadFactor: 75, difot: 95, pod: 90 };

router.get('/', can('KPI'), h(async (req, res) => {
  const to = str(req.query.sampai) || f.isoDate(new Date());
  const d = new Date(); d.setDate(d.getDate() - 29);
  const from = str(req.query.dari) || f.isoDate(d);
  const k = await stats.kpis(req.poolIds, from, to);
  const trend = await stats.ontimeTrend(req.poolIds, from, to);
  const drivers = await db.many(
    `SELECT d.nama, COUNT(DISTINCT t.id)::int trip, COUNT(ts.id)::int drop,
            COUNT(ts.id) FILTER (WHERE ${stats.ONTIME})::int tepat,
            (SELECT COUNT(*)::int FROM exception_tiket e JOIN trip x ON x.id=e.trip_id WHERE x.pengemudi_id=d.id AND x.tanggal BETWEEN $2 AND $3) exc
       FROM pengemudi d JOIN trip t ON t.pengemudi_id=d.id JOIN trip_stop ts ON ts.trip_id=t.id JOIN order_drop od ON od.id=ts.order_drop_id
      WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND ts.status IN ('terkirim','dengan_catatan')
      GROUP BY d.id, d.nama ORDER BY (COUNT(ts.id) FILTER (WHERE ${stats.ONTIME}))::float / NULLIF(COUNT(ts.id),0) ASC, d.nama`, [req.poolIds, from, to]);
  res.render('kpi', { title: 'Evaluasi KPI', from, to, k, trend, drivers, TARGET });
}));

module.exports = router;
