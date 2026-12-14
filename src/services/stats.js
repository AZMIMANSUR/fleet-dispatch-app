// Angka dashboard & KPI. Semua fungsi dibatasi daftar pool (lingkup pengguna).
const db = require('../db');

// tepat waktu = tiba sebelum batas akhir jendela pada tanggal trip
const ONTIME = `(ts.tiba IS NOT NULL AND ts.tiba <= (t.tanggal + od.jendela_selesai))`;

async function ontime(poolIds, from, to) {
  return db.one(
    `SELECT COUNT(*) FILTER (WHERE ${ONTIME})::int AS tepat, COUNT(*)::int AS total
       FROM trip_stop ts JOIN trip t ON t.id=ts.trip_id JOIN order_drop od ON od.id=ts.order_drop_id
      WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND ts.status IN ('terkirim','dengan_catatan')`,
    [poolIds, from, to]);
}

// utilisasi = unit-hari jalan / unit-hari siap (unit siap = aktif - servis - diblokir)
async function utilisasi(poolIds, from, to) {
  const r = await db.one(
    `WITH hari AS (SELECT generate_series($2::date, $3::date, '1 day')::date AS d),
     jalan AS (SELECT COUNT(DISTINCT (t.unit_id, t.tanggal))::int n FROM trip t
                WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND t.status IN ('berangkat','kembali','ditutup') AND t.unit_id IS NOT NULL),
     siap AS (SELECT COUNT(*)::int n FROM unit u CROSS JOIN hari WHERE u.pool_id = ANY($1) AND u.status NOT IN ('servis','diblokir'))
     SELECT (SELECT n FROM jalan) AS jalan, (SELECT n FROM siap) AS siap`,
    [poolIds, from, to]);
  return { ...r, persen: r.siap ? (100 * r.jalan) / r.siap : null };
}

async function fleetStatus(poolIds) {
  return db.many(`SELECT status, COUNT(*)::int n FROM unit WHERE pool_id = ANY($1) GROUP BY status`, [poolIds]);
}

async function kpis(poolIds, from, to) {
  const ot = await ontime(poolIds, from, to);
  const ut = await utilisasi(poolIds, from, to);
  const units = await db.one(`SELECT COUNT(*)::int total, COUNT(*) FILTER (WHERE status NOT IN ('servis','diblokir'))::int siap FROM unit WHERE pool_id = ANY($1)`, [poolIds]);
  const lf = await db.one(
    `SELECT AVG(beban / NULLIF(u.kapasitas_kg,0)) * 100 AS persen FROM (
       SELECT t.id, t.unit_id, SUM(od.berat_kg) AS beban FROM trip t
         JOIN trip_stop ts ON ts.trip_id=t.id JOIN order_drop od ON od.id=ts.order_drop_id
        WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND t.status IN ('berangkat','kembali','ditutup') GROUP BY t.id, t.unit_id) x
       JOIN unit u ON u.id = x.unit_id`, [poolIds, from, to]);
  const difot = await db.one(
    `SELECT COUNT(*) FILTER (WHERE sa.koli_terima = sa.koli_kirim AND ${ONTIME})::int ok, COUNT(*)::int total
       FROM surat_angkut sa JOIN trip_stop ts ON ts.id=sa.trip_stop_id JOIN trip t ON t.id=ts.trip_id JOIN order_drop od ON od.id=ts.order_drop_id
      WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND sa.status IN ('diterima','dengan_catatan','ditolak')`, [poolIds, from, to]);
  const pod = await db.one(
    `SELECT COUNT(*) FILTER (WHERE sa.fisik_kembali IS NOT NULL AND sa.fisik_kembali <= t.tanggal + 3)::int ok, COUNT(*)::int total
       FROM surat_angkut sa JOIN trip_stop ts ON ts.id=sa.trip_stop_id JOIN trip t ON t.id=ts.trip_id
      WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND t.tanggal <= CURRENT_DATE - 3 AND sa.status <> 'terbit'`, [poolIds, from, to]);
  const biaya = await db.one(
    `SELECT COALESCE(SUM(uj.total_aktual),0) AS biaya_uj, COALESCE(SUM(t.km_aktual),0) km
       FROM trip t LEFT JOIN uang_jalan uj ON uj.trip_id=t.id
      WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND t.status='ditutup'`, [poolIds, from, to]);
  const exc = await db.many(
    `SELECT e.jenis, COUNT(*)::int n FROM exception_tiket e JOIN trip t ON t.id=e.trip_id
      WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 GROUP BY e.jenis ORDER BY n DESC`, [poolIds, from, to]);
  const late = await db.many(
    `SELECT dp.nama_zona, COUNT(*)::int n FROM trip_stop ts JOIN trip t ON t.id=ts.trip_id JOIN order_drop od ON od.id=ts.order_drop_id
       LEFT JOIN drop_point dp ON dp.id=od.drop_point_id
      WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND ts.status IN ('terkirim','dengan_catatan') AND NOT ${ONTIME}
      GROUP BY dp.nama_zona ORDER BY n DESC LIMIT 5`, [poolIds, from, to]);
  return {
    ontime: { ...ot, persen: ot.total ? (100 * ot.tepat) / ot.total : null },
    utilisasi: ut,
    availability: { ...units, persen: units.total ? (100 * units.siap) / units.total : null },
    loadFactor: lf.persen === null ? null : Number(lf.persen),
    difot: { ...difot, persen: difot.total ? (100 * difot.ok) / difot.total : null },
    pod: { ...pod, persen: pod.total ? (100 * pod.ok) / pod.total : null },
    biayaPerKm: biaya.km ? biaya.biaya_uj / biaya.km : null,
    km: biaya.km,
    exceptions: exc,
    lateZones: late
  };
}

// tren on-time harian
async function ontimeTrend(poolIds, from, to) {
  return db.many(
    `SELECT t.tanggal::text AS tanggal, COUNT(*) FILTER (WHERE ${ONTIME})::int tepat, COUNT(*)::int total
       FROM trip_stop ts JOIN trip t ON t.id=ts.trip_id JOIN order_drop od ON od.id=ts.order_drop_id
      WHERE t.pool_id = ANY($1) AND t.tanggal BETWEEN $2 AND $3 AND ts.status IN ('terkirim','dengan_catatan')
      GROUP BY t.tanggal ORDER BY t.tanggal`, [poolIds, from, to]);
}

module.exports = { ONTIME, ontime, utilisasi, fleetStatus, kpis, ontimeTrend };
