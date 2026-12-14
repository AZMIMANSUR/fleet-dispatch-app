const express = require('express');
const db = require('../db');
const stats = require('../services/stats');
const f = require('../lib/format');
const charts = require('../lib/charts');
const { h } = require('../lib/http');
const { can } = require('../middleware/auth');

const router = express.Router();

function period(p) {
  const today = new Date();
  const from = new Date(today);
  if (p === 'minggu') from.setDate(today.getDate() - 6);
  if (p === 'bulan') from.setDate(today.getDate() - 29);
  return { from: f.isoDate(from), to: f.isoDate(today) };
}

router.get('/', can('DASHBOARD'), h(async (req, res) => {
  const p = ['hari', 'minggu', 'bulan'].includes(req.query.periode) ? req.query.periode : 'hari';
  const { from, to } = period(p);
  const pools = req.poolIds;

  const order = await db.one(
    `SELECT COUNT(*)::int masuk, COUNT(*) FILTER (WHERE status IN ('baru','menunggu_klarifikasi'))::int validasi,
            COUNT(*) FILTER (WHERE status='dikonfirmasi')::int belum_trip
       FROM orders WHERE pool_id = ANY($1) AND created_at::date BETWEEN $2 AND $3`, [pools, from, to]);
  const openOrders = await db.one(
    `SELECT COUNT(*) FILTER (WHERE status IN ('baru','menunggu_klarifikasi'))::int validasi, COUNT(*) FILTER (WHERE status='dikonfirmasi')::int belum_trip
       FROM orders WHERE pool_id = ANY($1)`, [pools]);
  const trip = await db.one(
    `SELECT COUNT(*) FILTER (WHERE status='berangkat')::int jalan, COUNT(*) FILTER (WHERE status='direncanakan')::int perlu_alokasi,
            COUNT(*) FILTER (WHERE status='teralokasi')::int siap_dispatch, COUNT(*) FILTER (WHERE status='kembali')::int perlu_tutup
       FROM trip WHERE pool_id = ANY($1) AND tanggal >= CURRENT_DATE - 7`, [pools]);
  const k = await stats.kpis(pools, from, to);
  const exc = await db.one(`SELECT COUNT(*)::int n FROM exception_tiket e JOIN trip t ON t.id=e.trip_id WHERE t.pool_id = ANY($1) AND e.status<>'selesai'`, [pools]);
  const sa = await db.one(
    `SELECT COUNT(*) FILTER (WHERE sa.fisik_kembali IS NULL AND sa.status<>'terbit')::int belum_kembali,
            COUNT(*) FILTER (WHERE sa.status_tagih='belum' AND sa.status IN ('diterima','dengan_catatan'))::int siap_tagih
       FROM surat_angkut sa JOIN spk s ON s.id=sa.spk_id JOIN trip t ON t.id=s.trip_id WHERE t.pool_id = ANY($1)`, [pools]);
  const pend = await db.one(`SELECT COALESCE(SUM(pendapatan_est),0) n FROM trip WHERE pool_id = ANY($1) AND tanggal BETWEEN $2 AND $3 AND status IN ('berangkat','kembali','ditutup')`, [pools, from, to]);
  const piutang = await db.one(`SELECT COUNT(*)::int n, COALESCE(SUM(total),0) s FROM invoice WHERE status<>'lunas' AND jatuh_tempo < CURRENT_DATE`);
  const kasbon = await db.one(`SELECT COUNT(*)::int n, COALESCE(SUM(uj.total_cair),0) s FROM uang_jalan uj JOIN trip t ON t.id=uj.trip_id WHERE t.pool_id = ANY($1) AND uj.status IN ('cair','dipertanggungjawabkan')`, [pools]);
  const fleet = await stats.fleetStatus(pools);

  const alerts = await db.many(
    `(SELECT 'Dokumen ' || d.jenis AS jenis, u.no_polisi AS objek, d.berlaku_sampai AS tgl, '/master/unit/' || u.id AS link
        FROM dokumen_unit d JOIN unit u ON u.id=d.unit_id WHERE u.pool_id = ANY($1) AND d.berlaku_sampai <= CURRENT_DATE + 30)
     UNION ALL
     (SELECT 'SIM pengemudi', d.nama, d.sim_berlaku, '/master/pengemudi/' || d.id FROM pengemudi d WHERE d.pool_id = ANY($1) AND d.status='aktif' AND d.sim_berlaku <= CURRENT_DATE + 30)
     ORDER BY tgl LIMIT 10`, [pools]);
  const serviceDue = await db.many(
    `SELECT u.id, u.no_polisi, u.odometer, ((u.odometer / u.interval_servis_km) + 1) * u.interval_servis_km AS batas
       FROM unit u WHERE u.pool_id = ANY($1) AND u.status <> 'servis'
        AND ((u.odometer / u.interval_servis_km) + 1) * u.interval_servis_km - u.odometer < 1500
      ORDER BY ((u.odometer / u.interval_servis_km) + 1) * u.interval_servis_km - u.odometer LIMIT 5`, [pools]);

  const perPool = await db.many(
    `SELECT p.id, p.kode, p.nama, b.nama AS branch,
       (SELECT COUNT(*)::int FROM orders o WHERE o.pool_id=p.id AND o.created_at::date BETWEEN $2 AND $3) AS order_n,
       (SELECT COUNT(*)::int FROM trip t WHERE t.pool_id=p.id AND t.tanggal BETWEEN $2 AND $3 AND t.status<>'batal') AS trip_n,
       (SELECT COUNT(*)::int FROM exception_tiket e JOIN trip t ON t.id=e.trip_id WHERE t.pool_id=p.id AND e.status<>'selesai') AS exc_n,
       (SELECT COALESCE(SUM(pendapatan_est),0) FROM trip t WHERE t.pool_id=p.id AND t.tanggal BETWEEN $2 AND $3 AND t.status IN ('berangkat','kembali','ditutup')) AS pend
       FROM pool p JOIN branch b ON b.id=p.branch_id WHERE p.id = ANY($1) ORDER BY b.nama, p.kode`, [pools, from, to]);
  for (const r of perPool) {
    const o = await stats.ontime([r.id], from, to);
    const u = await stats.utilisasi([r.id], from, to);
    r.ontime = o.total ? (100 * o.tepat) / o.total : null;
    r.util = u.persen;
  }

  // tren harian: 14 hari untuk "hari ini", selain itu sepanjang periode
  const nHari = p === 'bulan' ? 30 : 14;
  const trendFrom = new Date(); trendFrom.setDate(trendFrom.getDate() - (nHari - 1));
  const daily = await db.many(
    `WITH hari AS (SELECT generate_series($2::date, CURRENT_DATE, '1 day')::date AS d)
     SELECT h.d::text AS tanggal,
       (SELECT COUNT(*)::int FROM trip t WHERE t.pool_id = ANY($1) AND t.tanggal=h.d AND t.status<>'batal') AS trip,
       (SELECT COALESCE(SUM(pendapatan_est),0)::float FROM trip t WHERE t.pool_id = ANY($1) AND t.tanggal=h.d AND t.status IN ('berangkat','kembali','ditutup')) AS pend,
       (SELECT COUNT(*) FILTER (WHERE ${stats.ONTIME})::int FROM trip_stop ts JOIN trip t ON t.id=ts.trip_id JOIN order_drop od ON od.id=ts.order_drop_id
          WHERE t.pool_id = ANY($1) AND t.tanggal=h.d AND ts.status IN ('terkirim','dengan_catatan')) AS tepat,
       (SELECT COUNT(*)::int FROM trip_stop ts JOIN trip t ON t.id=ts.trip_id
          WHERE t.pool_id = ANY($1) AND t.tanggal=h.d AND ts.status IN ('terkirim','dengan_catatan')) AS drop_n
     FROM hari h ORDER BY h.d`, [pools, f.isoDate(trendFrom)]);
  const HARI = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const today = f.isoDate(new Date());
  const days = daily.map((d) => {
    const dt = new Date(d.tanggal + 'T00:00:00');
    return { ...d, ontime: d.drop_n ? (100 * d.tepat) / d.drop_n : null, today: d.tanggal === today,
      short: nHari > 14 ? String(dt.getDate()) : HARI[dt.getDay()] + ' ' + dt.getDate(), label: f.tanggal(d.tanggal) };
  });

  // pembanding periode sebelumnya (panjang sama)
  const len = Math.round((new Date(to) - new Date(from)) / 86400000) + 1;
  const pf = new Date(from); pf.setDate(pf.getDate() - len);
  const pt = new Date(from); pt.setDate(pt.getDate() - 1);
  const prevPend = await db.one(`SELECT COALESCE(SUM(pendapatan_est),0)::float n FROM trip WHERE pool_id = ANY($1) AND tanggal BETWEEN $2 AND $3 AND status IN ('berangkat','kembali','ditutup')`, [pools, f.isoDate(pf), f.isoDate(pt)]);
  const prevOt = await stats.ontime(pools, f.isoDate(pf), f.isoDate(pt));
  const delta = (now, before) => (before ? ((now - before) / before) * 100 : null);
  const cmp = {
    pend: delta(Number(pend.n), prevPend.n),
    ontime: prevOt.total && k.ontime.persen !== null ? k.ontime.persen - (100 * prevOt.tepat) / prevOt.total : null,
    label: p === 'hari' ? 'kemarin' : p === 'minggu' ? '7 hari sebelumnya' : '30 hari sebelumnya'
  };

  // alur trip saat ini (tidak tergantung periode)
  const flow = await db.one(
    `SELECT (SELECT COUNT(*)::int FROM orders WHERE pool_id = ANY($1) AND status IN ('baru','menunggu_klarifikasi')) AS validasi,
            (SELECT COUNT(*)::int FROM orders WHERE pool_id = ANY($1) AND status='dikonfirmasi') AS siap_rencana,
            COUNT(*) FILTER (WHERE status='direncanakan')::int AS alokasi,
            COUNT(*) FILTER (WHERE status='teralokasi')::int AS dispatch,
            COUNT(*) FILTER (WHERE status='berangkat')::int AS jalan,
            COUNT(*) FILTER (WHERE status='kembali')::int AS tutup,
            COUNT(*) FILTER (WHERE status='ditutup' AND tanggal=CURRENT_DATE)::int AS selesai
       FROM trip WHERE pool_id = ANY($1) AND tanggal >= CURRENT_DATE - 7`, [pools]);
  const excLv = await db.many(`SELECT e.level, COUNT(*)::int n FROM exception_tiket e JOIN trip t ON t.id=e.trip_id WHERE t.pool_id = ANY($1) AND e.status<>'selesai' GROUP BY e.level ORDER BY e.level DESC`, [pools]);

  const aktif = perPool.filter((r) => r.order_n || r.trip_n || r.exc_n || Number(r.pend));
  const sepi = perPool.filter((r) => !aktif.includes(r));
  const maxPend = Math.max(1, ...aktif.map((r) => Number(r.pend)));
  aktif.sort((a, b) => Number(b.pend) - Number(a.pend) || b.trip_n - a.trip_n);

  const jam = new Date().getHours();
  const sapa = jam < 11 ? 'Selamat pagi' : jam < 15 ? 'Selamat siang' : jam < 18 ? 'Selamat sore' : 'Selamat malam';

  res.render('dashboard', { title: 'Dashboard', p, from, to, order, openOrders, trip, k, exc, sa, pend, piutang, kasbon, fleet, alerts, serviceDue,
    perPool, aktif, sepi, maxPend, days, cmp, flow, excLv, charts, sapa, nHari });
}));

module.exports = router;
