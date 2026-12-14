const express = require('express');
const db = require('../db');
const { h } = require('../lib/http');
const { can } = require('../middleware/auth');

const router = express.Router();

const GPS_STALE_MIN = 15;   // posisi dianggap hilang bila tidak terbarui lebih dari ini
const MEPET_MIN = 30;       // sisa waktu ke batas jendela di bawah ini = mepet

// jarak garis lurus (km)
function km(a, b) {
  const R = 6371, rad = (x) => (Number(x) * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function durasi(menit) {
  const m = Math.max(0, Math.round(menit));
  if (m < 60) return `${m} mnt`;
  const j = Math.floor(m / 60), r = m % 60;
  return r ? `${j} j ${r} mnt` : `${j} j`;
}

function batasJendela(tanggal, jam) {
  const [y, mo, d] = String(tanggal).slice(0, 10).split('-').map(Number);
  const [hh, mm] = String(jam).split(':').map(Number);
  return new Date(y, mo - 1, d, hh, mm);
}

async function load(poolIds) {
  const now = new Date();
  const trips = await db.many(
    `SELECT t.id, t.no_trip, t.tanggal, t.status, t.berangkat_at, t.kembali_at, u.no_polisi, u.jenis AS unit_jenis,
            d.nama AS pengemudi, d.no_whatsapp, p.kode AS pool_kode, r.kode AS rute_kode, r.nama AS rute_nama,
       (SELECT row_to_json(g) FROM (SELECT waktu, lat, lng, kecepatan FROM gps_log WHERE unit_id=t.unit_id ORDER BY waktu DESC LIMIT 1) g) AS gps
       FROM trip t JOIN pool p ON p.id=t.pool_id LEFT JOIN unit u ON u.id=t.unit_id LEFT JOIN pengemudi d ON d.id=t.pengemudi_id
       LEFT JOIN rute r ON r.id=t.rute_id
      WHERE t.pool_id = ANY($1) AND t.status IN ('berangkat','kembali') ORDER BY t.berangkat_at`, [poolIds]);
  const ids = trips.map((t) => t.id);
  const stops = ids.length ? await db.many(
    `SELECT ts.id, ts.trip_id, ts.urutan, ts.status, ts.eta, ts.tiba, ts.tiba_via, ts.selesai, od.nama_penerima, od.alamat, od.lat, od.lng,
            od.jendela_mulai, od.jendela_selesai, od.koli, od.pic_penerima
       FROM trip_stop ts JOIN order_drop od ON od.id=ts.order_drop_id WHERE ts.trip_id = ANY($1) ORDER BY ts.trip_id, ts.urutan`, [ids]) : [];
  const exc = ids.length ? await db.many(
    `SELECT * FROM exception_tiket WHERE trip_id = ANY($1) AND status<>'selesai' ORDER BY level DESC, dibuat`, [ids]) : [];

  trips.forEach((t) => {
    t.stops = stops.filter((s) => s.trip_id === t.id);
    t.exceptions = exc.filter((e) => e.trip_id === t.id).map((e) => ({ ...e, umur: (now - new Date(e.dibuat)) < 60000 ? 'baru saja' : durasi((now - new Date(e.dibuat)) / 60000) }));
    t.total = t.stops.length;
    t.selesai = t.stops.filter((s) => ['terkirim', 'dengan_catatan', 'gagal'].includes(s.status)).length;
    const next = t.stops.find((s) => ['berikutnya', 'menunggu'].includes(s.status));
    t.next = next || null;
    t.flags = [];

    // ETA drop berikutnya dibanding batas jendela
    t.eta = 'mute';
    if (next && next.tiba) {
      // sudah tiba di drop yang dituju: nilai ketepatan dari jam tiba, bukan ETA
      const lewat = (new Date(next.tiba) - batasJendela(t.tanggal, next.jendela_selesai)) / 60000;
      t.eta = lewat > 0 ? 'bad' : 'ok';
      t.etaText = lewat > 0 ? `tiba terlambat ${durasi(lewat)}` : 'tiba tepat waktu';
      if (lewat > 0) t.flags.push('telat');
    } else if (next && next.eta) {
      const batas = batasJendela(t.tanggal, next.jendela_selesai);
      const sisa = (batas - new Date(next.eta)) / 60000;
      t.eta = sisa < 0 ? 'bad' : sisa < MEPET_MIN ? 'warn' : 'ok';
      t.etaText = sisa < 0 ? `lewat ${durasi(-sisa)} dari jendela` : `sisa ${durasi(sisa)} sebelum jendela tutup`;
      if (t.eta === 'bad') t.flags.push('telat');
      if (t.eta === 'warn') t.flags.push('mepet');
    }

    // posisi
    if (t.gps) {
      t.gps.umur = (now - new Date(t.gps.waktu)) / 60000;
      t.gps.umurText = t.gps.umur < 1 ? 'baru saja' : `${durasi(t.gps.umur)} lalu`;
      t.gps.stale = t.status === 'berangkat' && t.gps.umur > GPS_STALE_MIN;
      if (t.gps.stale) t.flags.push('gps');
      if (next && next.lat && next.lng) t.gps.jarak = km(t.gps, next);
      t.gps.berhenti = Number(t.gps.kecepatan) === 0;
    } else if (t.status === 'berangkat') {
      t.flags.push('gps');
    }
    if (t.exceptions.length) t.flags.push('exception');

    // skor urgensi: makin besar makin di atas
    const lv = Math.max(0, ...t.exceptions.map((e) => e.level));
    t.score = (lv ? 60 + lv * 15 : 0) + (t.eta === 'bad' ? 80 : t.eta === 'warn' ? 40 : 0) + (t.flags.includes('gps') ? 50 : 0)
      + t.exceptions.filter((e) => e.status === 'terbuka').length * 10;
    t.tone = lv >= 2 || t.eta === 'bad' ? 'bad' : t.score > 0 ? 'warn' : 'ok';
    if (t.status === 'kembali') t.tone = 'mute';
  });

  const jalan = trips.filter((t) => t.status === 'berangkat').sort((a, b) => b.score - a.score || new Date(a.berangkat_at) - new Date(b.berangkat_at));
  const kembali = trips.filter((t) => t.status === 'kembali').sort((a, b) => new Date(a.kembali_at) - new Date(b.kembali_at));
  const count = {
    jalan: jalan.length,
    tindakan: jalan.filter((t) => t.score > 0).length,
    telat: jalan.filter((t) => t.flags.includes('telat') || t.flags.includes('mepet')).length,
    exception: jalan.reduce((n, t) => n + t.exceptions.length, 0),
    gps: jalan.filter((t) => t.flags.includes('gps')).length,
    kembali: kembali.length
  };
  return { jalan, kembali, count, now, excIds: exc.map((e) => e.id) };
}

const FILTERS = {
  semua: { label: 'Sedang jalan', test: () => true },
  tindakan: { label: 'Perlu tindakan', test: (t) => t.score > 0 },
  telat: { label: 'Berisiko telat', test: (t) => t.flags.includes('telat') || t.flags.includes('mepet') },
  exception: { label: 'Exception terbuka', test: (t) => t.flags.includes('exception') },
  gps: { label: 'GPS hilang', test: (t) => t.flags.includes('gps') }
};

router.get('/', can('MONITORING'), h(async (req, res) => {
  const data = await load(req.poolIds);
  const filter = (FILTERS[req.query.f] || req.query.f === 'kembali') ? req.query.f : 'semua';
  const rows = filter === 'kembali' ? data.kembali : data.jalan.filter(FILTERS[filter].test);
  const view = { title: 'Monitoring perjalanan', ...data, rows, filter, FILTERS, GPS_STALE_MIN, durasi };
  if (req.query.partial === '1') return res.render('monitoring_board', view);
  res.render('monitoring', view);
}));

module.exports = router;
