const express = require('express');
const db = require('../db');
const { h } = require('../lib/http');
const { can } = require('../middleware/auth');

const router = express.Router();

router.get('/', can('TUTUP_TRIP'), h(async (req, res) => {
  const base = `SELECT t.*, u.no_polisi, d.nama AS pengemudi, uj.status AS uj_status, uj.total_cair, uj.total_aktual, uj.selisih, uj.selisih_selesai_at,
       (SELECT COUNT(*)::int FROM trip_stop ts WHERE ts.trip_id=t.id) AS total,
       (SELECT COUNT(*)::int FROM surat_angkut sa JOIN trip_stop ts ON ts.id=sa.trip_stop_id WHERE ts.trip_id=t.id AND sa.status<>'terbit') AS pod,
       (SELECT COUNT(*)::int FROM berita_acara b JOIN surat_angkut sa ON sa.id=b.sa_id JOIN trip_stop ts ON ts.id=sa.trip_stop_id WHERE ts.trip_id=t.id) AS ba
       FROM trip t LEFT JOIN unit u ON u.id=t.unit_id LEFT JOIN pengemudi d ON d.id=t.pengemudi_id LEFT JOIN uang_jalan uj ON uj.trip_id=t.id
      WHERE t.pool_id = ANY($1)`;
  const open = await db.many(base + ` AND t.status='kembali' ORDER BY t.kembali_at`, [req.poolIds]);
  const closed = await db.many(base + ` AND t.status='ditutup' AND t.tanggal >= CURRENT_DATE - 7 ORDER BY t.tanggal DESC, t.no_trip DESC LIMIT 40`, [req.poolIds]);
  res.render('closing', { title: 'Tutup trip', open, closed });
}));

module.exports = router;
