// Detail trip dan semua aksi per tahap (perencanaan -> alokasi -> dispatch -> monitoring -> tutup)
const express = require('express');
const db = require('../db');
const audit = require('../lib/audit');
const tripSvc = require('../services/trip');
const f = require('../lib/format');
const { h, fail, num, str, arr } = require('../lib/http');
const { can, assertPool } = require('../middleware/auth');
const upload = require('../lib/upload');

const router = express.Router();

async function load(req, t = db) {
  const trip = await tripSvc.getTrip(req.params.id, t);
  assertPool(req, trip.pool_id);
  return trip;
}
const back = (res, id, anchor = '') => res.redirect(`/trip/${id}${anchor ? '#' + anchor : ''}`);
const anyPerm = (req, pairs) => pairs.some(([m, a]) => req.perms[m] && req.perms[m][a]);

router.get('/:id', h(async (req, res) => {
  if (!anyPerm(req, [['PLANNING', 'lihat'], ['ALOKASI', 'lihat'], ['DISPATCH', 'lihat'], ['MONITORING', 'lihat'], ['TUTUP_TRIP', 'lihat']])) throw fail(403, 'Tidak punya akses ke trip.');
  const trip = await load(req);
  const ready = await tripSvc.dispatchReadiness(trip.id);
  let units = [], drivers = [];
  if (['direncanakan', 'teralokasi'].includes(trip.status)) {
    units = (await tripSvc.eligibleUnits(trip)).map((u) => ({ ...u, problem: tripSvc.unitProblem(u, trip) }));
    drivers = (await tripSvc.eligibleDrivers(trip)).map((d) => ({ ...d, problem: tripSvc.driverProblem(d, trip) }));
  }
  const p2hItems = ready.p2h ? await db.many('SELECT * FROM p2h_item WHERE p2h_id=$1 ORDER BY id', [ready.p2h.id]) : [];
  const ujItems = ready.uj ? await db.many('SELECT * FROM uang_jalan_item WHERE uang_jalan_id=$1 ORDER BY id', [ready.uj.id]) : [];
  const podFoto = await db.many(`SELECT pf.id, pf.trip_stop_id, pf.sumber, pf.nama_file, pf.mime, pf.ukuran, pf.diunggah_at FROM pod_foto pf
    JOIN trip_stop ts ON ts.id=pf.trip_stop_id WHERE ts.trip_id=$1 ORDER BY pf.id`, [trip.id]);
  trip.stops.forEach((st) => { st.foto = podFoto.filter((x) => x.trip_stop_id === st.id); });
  const buktiRows = ready.uj ? await db.many('SELECT id, uang_jalan_item_id, jenis, nama_file, mime, ukuran, diunggah_at FROM bukti_transaksi WHERE uang_jalan_id=$1 ORDER BY id', [ready.uj.id]) : [];
  ujItems.forEach((it) => { it.files = buktiRows.filter((x) => x.uang_jalan_item_id === it.id); });
  const buktiSelisih = buktiRows.filter((x) => x.jenis === 'selisih');
  const waLog = await db.many('SELECT n.*, d.nama FROM notifikasi_wa n LEFT JOIN pengemudi d ON d.id=n.pengemudi_id WHERE trip_id=$1 ORDER BY id DESC', [trip.id]);
  const exceptions = await db.many('SELECT * FROM exception_tiket WHERE trip_id=$1 ORDER BY dibuat DESC', [trip.id]);
  const spk = await db.many('SELECT s.*, o.no_order, c.nama AS pelanggan FROM spk s JOIN orders o ON o.id=s.order_id JOIN pelanggan c ON c.id=o.pelanggan_id WHERE s.trip_id=$1 ORDER BY s.no_spk', [trip.id]);
  const ba = await db.many(
    `SELECT b.*, sa.no_sa FROM berita_acara b JOIN surat_angkut sa ON sa.id=b.sa_id JOIN trip_stop ts ON ts.id=sa.trip_stop_id WHERE ts.trip_id=$1 ORDER BY b.id`, [trip.id]);
  const gps = trip.unit_id ? await db.one('SELECT * FROM gps_log WHERE unit_id=$1 ORDER BY waktu DESC LIMIT 1', [trip.unit_id]) : null;
  const p2hDef = tripSvc.P2H_ITEMS;
  res.render('trip', {
    title: trip.no_trip, trip, ready, units, drivers, p2hItems, ujItems, buktiSelisih, uploadAccept: upload.ACCEPT, uploadMaxMb: upload.MAX_MB, waLog, exceptions, spk, ba, gps, p2hDef,
    waSimulasi: (process.env.WA_DRIVER || 'log') === 'log'
  });
}));

// ---------- perencanaan ----------
router.post('/:id/stop/:sid/geser', can('PLANNING', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  if (trip.status !== 'direncanakan') throw fail(400, 'Urutan hanya bisa diubah sebelum alokasi.');
  const i = trip.stops.findIndex((s) => Number(s.id) === Number(req.params.sid));
  const j = req.body.arah === 'naik' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= trip.stops.length) return back(res, trip.id, 'stop');
  await db.tx(async (t) => {
    await t.query('UPDATE trip_stop SET urutan=$2 WHERE id=$1', [trip.stops[i].id, trip.stops[j].urutan]);
    await t.query('UPDATE trip_stop SET urutan=$2 WHERE id=$1', [trip.stops[j].id, trip.stops[i].urutan]);
  });
  back(res, trip.id, 'stop');
}));

router.post('/:id/stop/:sid/hapus', can('PLANNING', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  if (trip.status !== 'direncanakan') throw fail(400, 'Drop hanya bisa dikeluarkan sebelum alokasi.');
  const stop = trip.stops.find((s) => Number(s.id) === Number(req.params.sid));
  if (!stop) throw fail(404, 'Drop tidak ada di trip ini.');
  await db.tx(async (t) => {
    await t.query('DELETE FROM trip_stop WHERE id=$1', [stop.id]);
    await t.query(`UPDATE trip_stop SET urutan = urutan - 1 WHERE trip_id=$1 AND urutan > $2`, [trip.id, stop.urutan]);
    await t.query(`UPDATE orders o SET status='dikonfirmasi' WHERE o.id=$1 AND NOT EXISTS (
       SELECT 1 FROM order_drop od JOIN trip_stop ts ON ts.order_drop_id=od.id WHERE od.order_id=o.id)`, [stop.order_id]);
    await tripSvc.recompute(t, trip.id);
  });
  req.flash('ok', `${stop.nama_penerima} dikeluarkan dari trip dan kembali ke daftar perencanaan.`);
  back(res, trip.id, 'stop');
}));

router.post('/:id/batal', can('PLANNING', 'hapus'), h(async (req, res) => {
  const trip = await load(req);
  await db.tx((t) => tripSvc.cancelTrip(t, trip.id));
  await audit.log(req, { aksi: 'batal', modul: 'PLANNING', entitas: 'trip', entitasId: trip.id, keterangan: trip.no_trip });
  req.flash('ok', `${trip.no_trip} dibatalkan. Drop kembali ke daftar perencanaan.`);
  res.redirect('/perencanaan');
}));

// ---------- alokasi ----------
router.post('/:id/alokasi', can('ALOKASI', 'buat'), h(async (req, res) => {
  const trip = await load(req);
  const fresh = await db.tx((t) => tripSvc.allocate(t, trip.id, Number(req.body.unit_id), Number(req.body.pengemudi_id)));
  await audit.log(req, { aksi: trip.status === 'teralokasi' ? 'ubah' : 'buat', modul: 'ALOKASI', entitas: 'trip', entitasId: trip.id, keterangan: `${fresh.no_trip}: ${fresh.no_polisi} · ${fresh.pengemudi}` });
  req.flash('ok', `Teralokasi ke ${fresh.no_polisi} · ${fresh.pengemudi}. Detail order dikirim otomatis ke WhatsApp pengemudi.`);
  back(res, trip.id, 'alokasi');
}));

router.post('/:id/wa/kirim-ulang', can('ALOKASI', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  if (trip.status !== 'teralokasi') throw fail(400, 'Hanya untuk trip teralokasi.');
  const d = await db.one('SELECT * FROM pengemudi WHERE id=$1', [trip.pengemudi_id]);
  await db.tx((t) => tripSvc.sendWa(t, trip, d, 'penugasan', '[ULANG] Penugasan ' + trip.no_trip + ' · ' + f.tanggal(trip.tanggal) + ' · unit ' + trip.no_polisi + '. Balas SIAP.'));
  req.flash('ok', 'Pesan penugasan dikirim ulang.');
  back(res, trip.id, 'alokasi');
}));

// Simulasi status WhatsApp saat WA_DRIVER=log (tanpa gateway)
router.post('/:id/wa/:nid/simulasi', can('ALOKASI', 'ubah'), h(async (req, res) => {
  if ((process.env.WA_DRIVER || 'log') !== 'log') throw fail(400, 'Simulasi hanya untuk mode WA_DRIVER=log.');
  const trip = await load(req);
  const st = req.body.status === 'dikonfirmasi' ? 'dikonfirmasi' : 'dibaca';
  await db.query(`UPDATE notifikasi_wa SET status=$3::text, waktu_baca=COALESCE(waktu_baca, now()), balasan=CASE WHEN $3::text='dikonfirmasi' THEN 'SIAP' ELSE balasan END WHERE id=$1 AND trip_id=$2`, [req.params.nid, trip.id, st]);
  back(res, trip.id, 'alokasi');
}));

// Simulasi pengemudi membalas "TIBA n" lewat WhatsApp (WA_DRIVER=log)
router.post('/:id/stop/:sid/simulasi-tiba', can('MONITORING', 'ubah'), h(async (req, res) => {
  if ((process.env.WA_DRIVER || 'log') !== 'log') throw fail(400, 'Simulasi hanya untuk mode WA_DRIVER=log.');
  const trip = await load(req);
  const s = await db.one('SELECT urutan FROM trip_stop WHERE id=$1 AND trip_id=$2', [req.params.sid, trip.id]);
  const drv = await db.one('SELECT no_whatsapp FROM pengemudi WHERE id=$1', [trip.pengemudi_id]);
  if (!s || !drv) throw fail(404, 'Drop atau pengemudi tidak ditemukan.');
  await require('../services/waInbound').handle({ dari: drv.no_whatsapp, balasan: 'TIBA ' + s.urutan });
  req.flash('ok', `Simulasi: pengemudi membalas "TIBA ${s.urutan}" di WhatsApp.`);
  back(res, trip.id, 'stop');
}));

// ---------- dispatch ----------
router.post('/:id/dokumen', can('DISPATCH', 'buat'), h(async (req, res) => {
  const trip = await load(req);
  if (trip.status !== 'teralokasi') throw fail(400, 'SPK/SA diterbitkan setelah alokasi dan sebelum berangkat.');
  await db.tx((t) => tripSvc.issueDocs(t, trip.id));
  await audit.log(req, { aksi: 'buat', modul: 'DISPATCH', entitas: 'spk', entitasId: trip.id, keterangan: 'Terbit SPK & SA ' + trip.no_trip });
  req.flash('ok', 'SPK per order dan SA per drop sudah terbit.');
  back(res, trip.id, 'dispatch');
}));

router.post('/:id/p2h', can('DISPATCH', 'buat'), h(async (req, res) => {
  const trip = await load(req);
  const hasil = tripSvc.P2H_ITEMS.map((_, i) => req.body['item_' + i] === 'temuan' ? 'temuan' : 'baik');
  const r = await db.tx((t) => tripSvc.recordP2H(t, trip.id, { odometer: num(req.body.odometer), hasil }));
  await audit.log(req, { aksi: 'buat', modul: 'DISPATCH', entitas: 'p2h', entitasId: r.p2h.id, keterangan: `P2H ${trip.no_trip}: ${r.status}` });
  if (r.status === 'layak') req.flash('ok', 'P2H tercatat: layak jalan.');
  else req.flash('bad', 'Ada temuan item kritis: unit tidak layak jalan, work order servis dibuat. Alokasikan unit lain.');
  back(res, trip.id, 'dispatch');
}));

router.post('/:id/uang-jalan/siapkan', can('DISPATCH', 'buat'), h(async (req, res) => {
  const trip = await load(req);
  if (trip.status !== 'teralokasi') throw fail(400, 'Uang jalan disiapkan untuk trip teralokasi.');
  await db.tx((t) => tripSvc.prepareUangJalan(t, trip.id));
  back(res, trip.id, 'uangjalan');
}));

router.post('/:id/uang-jalan/nominal', can('DISPATCH', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  const uj = await db.one('SELECT * FROM uang_jalan WHERE trip_id=$1', [trip.id]);
  if (!uj || uj.status !== 'belum_cair') throw fail(400, 'Nominal hanya bisa diubah sebelum disetujui.');
  await db.tx(async (t) => {
    const items = await t.many('SELECT * FROM uang_jalan_item WHERE uang_jalan_id=$1 ORDER BY id', [uj.id]);
    for (const it of items) {
      const v = num(req.body['nominal_' + it.id]);
      if (v !== null && v >= 0) await t.query('UPDATE uang_jalan_item SET nominal_standar=$2 WHERE id=$1', [it.id, v]);
    }
    await t.query('UPDATE uang_jalan SET total_cair=(SELECT SUM(nominal_standar) FROM uang_jalan_item WHERE uang_jalan_id=$1), metode=$2 WHERE id=$1',
      [uj.id, req.body.metode === 'transfer' ? 'transfer' : 'tunai']);
  });
  req.flash('ok', 'Rincian uang jalan disimpan.');
  back(res, trip.id, 'uangjalan');
}));

router.post('/:id/uang-jalan/setujui', can('DISPATCH', 'setujui'), h(async (req, res) => {
  const trip = await load(req);
  const uj = await db.one("UPDATE uang_jalan SET status='disetujui', disetujui_oleh=$2 WHERE trip_id=$1 AND status='belum_cair' RETURNING *", [trip.id, req.user.id]);
  if (!uj) throw fail(400, 'Uang jalan tidak dalam status menunggu persetujuan.');
  await audit.log(req, { aksi: 'setujui', modul: 'DISPATCH', entitas: 'uang_jalan', entitasId: uj.id, keterangan: `${trip.no_trip} ${f.rupiah(uj.total_cair)}` });
  req.flash('ok', 'Uang jalan disetujui.');
  back(res, trip.id, 'uangjalan');
}));

router.post('/:id/uang-jalan/cair', can('DISPATCH', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  const uj = await db.one("UPDATE uang_jalan SET status='cair', cair_at=now() WHERE trip_id=$1 AND status='disetujui' RETURNING *", [trip.id]);
  if (!uj) throw fail(400, 'Uang jalan harus disetujui lebih dulu.');
  await audit.log(req, { aksi: 'ubah', modul: 'DISPATCH', entitas: 'uang_jalan', entitasId: uj.id, keterangan: `Cair ${f.rupiah(uj.total_cair)} (${uj.metode})` });
  req.flash('ok', `Uang jalan ${f.rupiah(uj.total_cair)} dicairkan (${uj.metode}).`);
  back(res, trip.id, 'uangjalan');
}));

router.post('/:id/gate-out', can('DISPATCH', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  await db.tx((t) => tripSvc.gateOut(t, trip.id));
  await audit.log(req, { aksi: 'ubah', modul: 'DISPATCH', entitas: 'trip', entitasId: trip.id, keterangan: 'Gate out ' + trip.no_trip });
  req.flash('ok', `${trip.no_trip} gate out. Pantau di Monitoring.`);
  back(res, trip.id);
}));

// ---------- monitoring & POD ----------
router.post('/:id/stop/:sid/tiba', can('MONITORING', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  await db.tx((t) => tripSvc.markArrived(t, req.params.sid));
  back(res, trip.id, 'stop');
}));

router.post('/:id/stop/:sid/pod', can('MONITORING', 'ubah'), upload.accept, h(async (req, res) => {
  const trip = await load(req);
  const b = req.body;
  const files = (req.files || []).filter((x) => x.fieldname === 'foto_sa');
  if (files.length !== (req.files || []).length) throw fail(400, 'File tidak dikenali.');
  if (files.length > 3) throw fail(400, 'Maksimal 3 foto SA.');
  await db.tx((t) => withFiles(files, async (saved) => {
    await tripSvc.recordPod(t, req.params.sid, {
      koliTerima: num(b.koli_terima) || 0, penerima: str(b.penerima), catatan: str(b.catatan), jenisCatatan: str(b.jenis), ditolak: b.ditolak === '1'
    });
    for (const x of saved) {
      await t.query(`INSERT INTO pod_foto (trip_stop_id, sumber, nama_file, file_key, mime, ukuran, sha256, diunggah_oleh) VALUES ($1,'manual',$2,$3,$4,$5,$6,$7)`,
        [req.params.sid, x.nama_file, x.file_key, x.mime, x.ukuran, x.sha256, req.user.id]);
    }
  }, { images: true }));
  await audit.log(req, { aksi: 'ubah', modul: 'MONITORING', entitas: 'trip_stop', entitasId: Number(req.params.sid), keterangan: 'POD ' + trip.no_trip + (files.length ? ` + ${files.length} foto SA` : '') });
  req.flash('ok', 'POD tercatat' + (files.length ? ` dengan ${files.length} foto SA.` : '.'));
  back(res, trip.id, 'stop');
}));

router.get('/:id/pod-foto/:fid', h(async (req, res) => {
  const trip = await load(req);
  const ft = await db.one('SELECT pf.* FROM pod_foto pf JOIN trip_stop ts ON ts.id=pf.trip_stop_id WHERE pf.id=$1 AND ts.trip_id=$2', [req.params.fid, trip.id]);
  if (!ft) throw fail(404, 'Foto SA tidak ditemukan.');
  res.set({
    'Content-Type': ft.mime,
    'Content-Disposition': `${req.query.unduh ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(ft.nama_file)}`,
    'Cache-Control': 'private, max-age=86400',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
  });
  res.sendFile(upload.fullPath(ft.file_key), (err) => { if (err && !res.headersSent) res.status(404).type('text').send('File foto tidak ada di penyimpanan.'); });
}));

router.post('/:id/exception', can('MONITORING', 'buat'), h(async (req, res) => {
  const trip = await load(req);
  const e = await db.one(`INSERT INTO exception_tiket (trip_id, jenis, level, keterangan) VALUES ($1,$2,$3,$4) RETURNING id`,
    [trip.id, req.body.jenis || 'lainnya', Math.min(3, Math.max(1, num(req.body.level) || 1)), str(req.body.keterangan)]);
  await audit.log(req, { aksi: 'buat', modul: 'MONITORING', entitas: 'exception_tiket', entitasId: e.id, keterangan: `${req.body.jenis} di ${trip.no_trip}` });
  req.flash('ok', 'Exception dicatat.');
  if (req.body.kembali === 'monitoring') { req.flash('ok', `Exception dicatat di ${trip.no_trip}.`); return res.redirect('/monitoring'); }
  back(res, trip.id, 'exception');
}));

router.post('/:id/exception/:eid', can('MONITORING', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  const st = ['ditangani', 'selesai'].includes(req.body.status) ? req.body.status : 'ditangani';
  const lv = num(req.body.level);
  await db.query(`UPDATE exception_tiket SET status=$3::text, level=COALESCE($4::int, level), selesai=CASE WHEN $3::text='selesai' THEN now() ELSE selesai END,
     keterangan=concat_ws(E'\\n', keterangan, $5::text) WHERE id=$1 AND trip_id=$2`, [req.params.eid, trip.id, st, lv, str(req.body.catatan)]);
  await audit.log(req, { aksi: 'ubah', modul: 'MONITORING', entitas: 'exception_tiket', entitasId: Number(req.params.eid), keterangan: `Exception ${st} di ${trip.no_trip}` });
  if (req.body.kembali === 'monitoring') { req.flash('ok', `Exception di ${trip.no_trip} ${st === 'selesai' ? 'diselesaikan' : 'ditandai sedang ditangani'}.`); return res.redirect('/monitoring'); }
  back(res, trip.id, 'exception');
}));

router.post('/:id/kembali', can('MONITORING', 'ubah'), h(async (req, res) => {
  const trip = await load(req);
  await db.tx((t) => tripSvc.returnToPool(t, trip.id, num(req.body.odometer)));
  await audit.log(req, { aksi: 'ubah', modul: 'MONITORING', entitas: 'trip', entitasId: trip.id, keterangan: 'Kembali ke pool ' + trip.no_trip });
  req.flash('ok', 'Unit tercatat kembali di pool. Lanjutkan tutup trip.');
  back(res, trip.id, 'tutup');
}));

// ---------- tutup trip ----------
// Simpan file yang lolos pemeriksaan; kalau transaksi DB gagal, file dihapus lagi
async function withFiles(files, fn, opts = {}) {
  const saved = upload.inspect(files, opts).map(upload.save);
  try { return await fn(saved); } catch (e) { saved.forEach((x) => upload.remove(x.file_key)); throw e; }
}
const insertBukti = (t, ujId, itemId, jenis, x, userId) => t.query(
  `INSERT INTO bukti_transaksi (uang_jalan_id, uang_jalan_item_id, jenis, nama_file, file_key, mime, ukuran, sha256, diunggah_oleh)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [ujId, itemId, jenis, x.nama_file, x.file_key, x.mime, x.ukuran, x.sha256, userId]);

router.post('/:id/pertanggungjawaban', can('TUTUP_TRIP', 'ubah'), upload.accept, h(async (req, res) => {
  const trip = await load(req);
  if (trip.status !== 'kembali') throw fail(400, 'Pertanggungjawaban diisi setelah unit kembali.');
  const uj = await db.one('SELECT * FROM uang_jalan WHERE trip_id=$1', [trip.id]);
  if (!uj || !['cair', 'dipertanggungjawabkan'].includes(uj.status)) throw fail(400, 'Uang jalan belum dicairkan.');
  const files = req.files || [];
  let jumlahFile = 0;
  await db.tx(async (t) => {
    const items = await t.many('SELECT * FROM uang_jalan_item WHERE uang_jalan_id=$1', [uj.id]);
    const ada = await t.many('SELECT uang_jalan_item_id, COUNT(*)::int n FROM bukti_transaksi WHERE uang_jalan_id=$1 AND jenis=\'pos\' GROUP BY 1', [uj.id]);
    const nAda = Object.fromEntries(ada.map((r) => [r.uang_jalan_item_id, r.n]));
    const ids = new Set(items.map((it) => 'file_' + it.id));
    if (files.some((x) => !ids.has(x.fieldname))) throw fail(400, 'File tidak dikenali.');
    await withFiles(files, async (saved) => {
      for (const it of items) {
        const a = num(req.body['aktual_' + it.id]);
        const nota = str(req.body['bukti_' + it.id]);
        const baru = saved.filter((x, i) => files[i].fieldname === 'file_' + it.id);
        const total = (nAda[it.id] || 0) + baru.length;
        if (a === null) throw fail(400, `Isi nominal aktual ${it.pos}.`);
        if (total > upload.MAX_PER_POS) throw fail(400, `Pos ${it.pos} maksimal ${upload.MAX_PER_POS} file bukti.`);
        if (a > 0 && !nota && !total && it.dasar !== 'borongan') throw fail(400, `Pos ${it.pos} butuh bukti: unggah foto nota atau isi nomor nota.`);
        await t.query('UPDATE uang_jalan_item SET nominal_aktual=$2, bukti_url=$3 WHERE id=$1', [it.id, a, nota]);
        for (const x of baru) await insertBukti(t, uj.id, it.id, 'pos', x, req.user.id);
        jumlahFile += baru.length;
      }
      await t.query(`UPDATE uang_jalan SET total_aktual=(SELECT SUM(nominal_aktual) FROM uang_jalan_item WHERE uang_jalan_id=$1),
         selisih = total_cair - (SELECT SUM(nominal_aktual) FROM uang_jalan_item WHERE uang_jalan_id=$1), status='dipertanggungjawabkan' WHERE id=$1`, [uj.id]);
    });
  });
  await audit.log(req, { aksi: 'ubah', modul: 'TUTUP_TRIP', entitas: 'uang_jalan', entitasId: uj.id,
    keterangan: 'Pertanggungjawaban ' + trip.no_trip + (jumlahFile ? ` + ${jumlahFile} file bukti` : '') });
  req.flash('ok', 'Pertanggungjawaban uang jalan disimpan' + (jumlahFile ? ` dengan ${jumlahFile} file bukti.` : '.'));
  back(res, trip.id, 'tutup');
}));

router.post('/:id/selisih', can('TUTUP_TRIP', 'setujui'), upload.accept, h(async (req, res) => {
  const trip = await load(req);
  if (trip.status !== 'kembali') throw fail(400, 'Selisih diselesaikan sebelum trip ditutup.');
  const files = (req.files || []).filter((x) => x.fieldname === 'file_selisih');
  if (files.length !== (req.files || []).length) throw fail(400, 'File tidak dikenali.');
  if (files.length > upload.MAX_PER_POS) throw fail(400, `Maksimal ${upload.MAX_PER_POS} file bukti.`);
  if (req.body.metode === 'transfer' && !files.length) throw fail(400, 'Untuk transfer, unggah bukti transfer.');
  const uj = await db.tx((t) => withFiles(files, async (saved) => {
    const r = await tripSvc.settleSelisih(t, trip.id, { metode: req.body.metode, catatan: str(req.body.catatan), userId: req.user.id });
    for (const x of saved) await insertBukti(t, r.id, null, 'selisih', x, req.user.id);
    return r;
  }));
  const nominal = f.rupiah(Math.abs(uj.selisih));
  const ket = uj.arah === 'dikembalikan_pengemudi' ? `Pengemudi mengembalikan ${nominal}` : uj.arah === 'diganti_perusahaan' ? `Perusahaan mengganti ${nominal} ke pengemudi` : 'Tidak ada selisih';
  await audit.log(req, { aksi: 'setujui', modul: 'TUTUP_TRIP', entitas: 'uang_jalan', entitasId: uj.id, keterangan: `${trip.no_trip}: ${ket} (${req.body.metode.replace('_', ' ')})` });
  req.flash('ok', ket + ' tercatat. Trip siap ditutup.');
  back(res, trip.id, 'tutup');
}));

// ---------- bukti transaksi ----------
async function loadBukti(req) {
  const trip = await load(req);
  const b = await db.one(
    `SELECT b.*, uj.status AS uj_status FROM bukti_transaksi b JOIN uang_jalan uj ON uj.id=b.uang_jalan_id
      WHERE b.id=$1 AND uj.trip_id=$2`, [req.params.bid, trip.id]);
  if (!b) throw fail(404, 'File bukti tidak ditemukan.');
  return { trip, b };
}

router.get('/:id/bukti/:bid', h(async (req, res) => {
  if (!anyPerm(req, [['DISPATCH', 'lihat'], ['TUTUP_TRIP', 'lihat'], ['REKONSILIASI', 'lihat']])) throw fail(403, 'Tidak punya akses ke bukti transaksi.');
  const { b } = await loadBukti(req);
  const disp = req.query.unduh ? 'attachment' : 'inline';
  res.set({
    'Content-Type': b.mime,
    'Content-Disposition': `${disp}; filename*=UTF-8''${encodeURIComponent(b.nama_file)}`,
    'Cache-Control': 'private, max-age=3600'
  });
  // gambar dibuka dalam sandbox; PDF tidak, karena penampil PDF browser menolak halaman ber-sandbox
  if (b.mime.startsWith('image/')) res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  else res.removeHeader('Content-Security-Policy');
  res.sendFile(upload.fullPath(b.file_key), (err) => {
    if (err && !res.headersSent) res.status(404).type('text').send('File bukti tidak ada di penyimpanan.');
  });
}));

// tambah bukti penyelesaian selisih setelah selisih dicatat (sebelum trip ditutup)
router.post('/:id/selisih/bukti', can('TUTUP_TRIP', 'setujui'), upload.accept, h(async (req, res) => {
  const trip = await load(req);
  if (trip.status !== 'kembali') throw fail(400, 'Bukti tidak bisa ditambah setelah trip ditutup.');
  const uj = await db.one('SELECT * FROM uang_jalan WHERE trip_id=$1', [trip.id]);
  if (!uj || !uj.selisih_selesai_at) throw fail(400, 'Catat penyelesaian selisih lebih dulu.');
  const files = req.files || [];
  if (!files.length) throw fail(400, 'Pilih file bukti yang akan diunggah.');
  if (files.some((x) => x.fieldname !== 'file_selisih')) throw fail(400, 'File tidak dikenali.');
  await db.tx(async (t) => {
    const ada = Number((await t.one("SELECT COUNT(*) n FROM bukti_transaksi WHERE uang_jalan_id=$1 AND jenis='selisih'", [uj.id])).n);
    if (ada + files.length > upload.MAX_PER_POS) throw fail(400, `Maksimal ${upload.MAX_PER_POS} file bukti selisih.`);
    await withFiles(files, async (saved) => { for (const x of saved) await insertBukti(t, uj.id, null, 'selisih', x, req.user.id); });
  });
  await audit.log(req, { aksi: 'ubah', modul: 'TUTUP_TRIP', entitas: 'uang_jalan', entitasId: uj.id, keterangan: `${trip.no_trip}: tambah ${files.length} bukti selisih` });
  req.flash('ok', `${files.length} file bukti selisih ditambahkan.`);
  back(res, trip.id, 'tutup');
}));

router.post('/:id/bukti/:bid/hapus', can('TUTUP_TRIP', 'ubah'), h(async (req, res) => {
  const { trip, b } = await loadBukti(req);
  if (trip.status !== 'kembali' || b.uj_status === 'selesai') throw fail(400, 'Bukti tidak bisa dihapus setelah trip ditutup.');
  if (b.jenis === 'selisih' && !req.perms.TUTUP_TRIP.setujui) throw fail(403, 'Bukti penyelesaian selisih hanya bisa dihapus oleh yang berhak menyetujui.');
  await db.query('DELETE FROM bukti_transaksi WHERE id=$1', [b.id]);
  upload.remove(b.file_key);
  await audit.log(req, { aksi: 'hapus', modul: 'TUTUP_TRIP', entitas: 'bukti_transaksi', entitasId: b.id, keterangan: `${trip.no_trip}: hapus bukti ${b.nama_file}` });
  req.flash('ok', `Bukti ${b.nama_file} dihapus.`);
  back(res, trip.id, 'tutup');
}));

router.post('/:id/tutup', can('TUTUP_TRIP', 'setujui'), h(async (req, res) => {
  const trip = await load(req);
  await db.tx((t) => tripSvc.closeTrip(t, trip.id));
  await audit.log(req, { aksi: 'setujui', modul: 'TUTUP_TRIP', entitas: 'trip', entitasId: trip.id, keterangan: 'Tutup ' + trip.no_trip });
  req.flash('ok', `${trip.no_trip} ditutup. SA siap masuk rekonsiliasi tagihan.`);
  back(res, trip.id);
}));

// ---------- cetak SPK + SA ----------
router.get('/:id/cetak/:spkId', h(async (req, res) => {
  const trip = await load(req);
  const spk = await db.one(
    `SELECT s.*, o.no_order, o.no_po, o.lokasi_muat, o.jenis_barang, c.nama AS pelanggan FROM spk s JOIN orders o ON o.id=s.order_id
       JOIN pelanggan c ON c.id=o.pelanggan_id WHERE s.id=$1 AND s.trip_id=$2`, [req.params.spkId, trip.id]);
  if (!spk) throw fail(404, 'SPK tidak ditemukan.');
  const sa = trip.stops.filter((s) => s.order_id === spk.order_id);
  res.render('print_spk', { title: spk.no_spk, trip, spk, sa });
}));

module.exports = router;
