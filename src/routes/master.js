// Data master: tarif rute, kontrak dedicated, dan CRUD generik (pelanggan, unit, pengemudi, branch, pool)
const express = require('express');
const db = require('../db');
const audit = require('../lib/audit');
const jobs = require('../services/jobs');
const kontrakSvc = require('../services/kontrak');
const { parseLokasi } = require('./order');
const upload = require('../lib/upload');
const f = require('../lib/format');
const { h, fail, num, str, arr } = require('../lib/http');
const { can, assertPool } = require('../middleware/auth');

const router = express.Router();
const JENIS_KENDARAAN = ['Engkel Box', 'CDD Box', 'CDD Bak', 'Fuso Box'];
const HARI = ['', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];

// ======================================================================
// Tarif rute & drop point
// ======================================================================
router.get('/tarif', can('TARIF'), h(async (req, res) => {
  const rows = await db.many(
    `SELECT r.*, p.kode AS pool_kode, c.nama AS pelanggan,
       (SELECT row_to_json(v) FROM (SELECT versi, tarif_jual_rute, berlaku_dari FROM tarif_versi WHERE rute_id=r.id AND status='aktif' ORDER BY versi DESC LIMIT 1) v) AS aktif,
       (SELECT COUNT(*)::int FROM drop_point d WHERE d.rute_id=r.id) AS drops,
       (SELECT COUNT(*)::int FROM tarif_versi v WHERE v.rute_id=r.id AND v.status='draf') AS draf
       FROM rute r JOIN pool p ON p.id=r.pool_id LEFT JOIN pelanggan c ON c.id=r.pelanggan_id
      WHERE r.pool_id = ANY($1) ORDER BY p.kode, r.kode`, [req.poolIds]);
  const pelanggan = await db.many('SELECT id, nama FROM pelanggan ORDER BY nama');
  res.render('master/tarif_list', { title: 'Tarif rute', rows, pelanggan, JENIS_KENDARAAN });
}));

router.post('/tarif', can('TARIF', 'buat'), h(async (req, res) => {
  const poolId = Number(req.body.pool_id);
  assertPool(req, poolId);
  const kode = (str(req.body.kode) || '').toUpperCase();
  if (!kode || !str(req.body.nama)) throw fail(400, 'Kode dan nama rute wajib.');
  const r = await db.tx(async (t) => {
    const rute = await t.one(
      `INSERT INTO rute (pool_id, pelanggan_id, kode, nama, jenis_kendaraan) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [poolId, num(req.body.pelanggan_id), kode, str(req.body.nama), req.body.jenis_kendaraan]);
    await t.query(`INSERT INTO tarif_versi (rute_id, versi, tarif_jual_rute, tarif_biaya_rute, berlaku_dari, status) VALUES ($1,1,$2,$3,CURRENT_DATE,'draf')`,
      [rute.id, num(req.body.tarif_jual_rute) || 0, num(req.body.tarif_biaya_rute) || 0]);
    return rute;
  });
  await audit.log(req, { aksi: 'buat', modul: 'TARIF', entitas: 'rute', entitasId: r.id, keterangan: r.kode });
  req.flash('ok', `Rute ${r.kode} dibuat dengan versi tarif draf. Tambahkan drop point lalu aktifkan versinya.`);
  res.redirect('/master/tarif/' + r.id);
}));

async function loadRute(req) {
  const r = await db.one(`SELECT r.*, p.kode AS pool_kode, p.nama AS pool_nama, c.nama AS pelanggan FROM rute r JOIN pool p ON p.id=r.pool_id
     LEFT JOIN pelanggan c ON c.id=r.pelanggan_id WHERE r.id=$1`, [req.params.id]);
  if (!r) throw fail(404, 'Rute tidak ditemukan.');
  assertPool(req, r.pool_id);
  return r;
}

router.get('/tarif/:id', can('TARIF'), h(async (req, res) => {
  const r = await loadRute(req);
  const versions = await db.many('SELECT * FROM tarif_versi WHERE rute_id=$1 ORDER BY versi DESC', [r.id]);
  const vid = Number(req.query.versi) || (versions.find((v) => v.status === 'draf') || versions.find((v) => v.status === 'aktif') || versions[0] || {}).id;
  const v = versions.find((x) => x.id === vid);
  const drops = await db.many(
    `SELECT d.*, td.tarif_jual, td.tarif_biaya FROM drop_point d LEFT JOIN tarif_drop td ON td.drop_point_id=d.id AND td.tarif_versi_id=$2
      WHERE d.rute_id=$1 ORDER BY d.urutan_standar`, [r.id, vid || 0]);
  let prev = 0;
  drops.forEach((d) => { d.dariSebelum = Number(d.jarak_dari_pool_km) - prev; prev = Number(d.jarak_dari_pool_km); });
  const pool = await db.one('SELECT * FROM pool WHERE id=$1', [r.pool_id]);
  res.render('master/tarif_detail', { title: r.kode, r, versions, v, drops, pool });
}));

router.post('/tarif/:id', can('TARIF', 'ubah'), h(async (req, res) => {
  const r = await loadRute(req);
  await db.query('UPDATE rute SET nama=$2, jenis_kendaraan=$3, pelanggan_id=$4, status=$5 WHERE id=$1',
    [r.id, str(req.body.nama), req.body.jenis_kendaraan, num(req.body.pelanggan_id), req.body.status === 'nonaktif' ? 'nonaktif' : 'aktif']);
  await audit.log(req, { aksi: 'ubah', modul: 'TARIF', entitas: 'rute', entitasId: r.id, keterangan: r.kode });
  req.flash('ok', 'Rute disimpan.');
  res.redirect('/master/tarif/' + r.id);
}));

router.post('/tarif/:id/drop', can('TARIF', 'ubah'), h(async (req, res) => {
  const r = await loadRute(req);
  const loc = require('./order').parseLokasi(req.body.lokasi);
  if (loc.lat === null) throw fail(400, 'Isi titik peta: koordinat "lat,lng" atau link Google Maps.');
  if (!str(req.body.nama_zona)) throw fail(400, 'Isi nama zona.');
  await db.tx(async (t) => {
    const n = await t.one('SELECT COALESCE(MAX(urutan_standar),0)+1 AS n FROM drop_point WHERE rute_id=$1', [r.id]);
    const dp = await t.one(`INSERT INTO drop_point (rute_id, nama_zona, lat, lng, radius_km, urutan_standar, jarak_dari_pool_km) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [r.id, str(req.body.nama_zona), loc.lat, loc.lng, num(req.body.radius_km) || 3, n.n, num(req.body.jarak_dari_pool_km) || 0]);
    const draft = await t.many("SELECT id FROM tarif_versi WHERE rute_id=$1 AND status='draf'", [r.id]);
    for (const v of draft) await t.query('INSERT INTO tarif_drop (tarif_versi_id, drop_point_id, tarif_jual, tarif_biaya) VALUES ($1,$2,$3,$4)', [v.id, dp.id, num(req.body.tarif_jual) || 0, num(req.body.tarif_biaya) || 0]);
  });
  await audit.log(req, { aksi: 'buat', modul: 'TARIF', entitas: 'drop_point', keterangan: `${r.kode}: ${req.body.nama_zona}` });
  req.flash('ok', 'Drop point ditambahkan. Tarifnya masuk ke versi draf.');
  res.redirect('/master/tarif/' + r.id);
}));

router.post('/tarif/:id/versi/:vid', can('TARIF', 'ubah'), h(async (req, res) => {
  const r = await loadRute(req);
  const v = await db.one('SELECT * FROM tarif_versi WHERE id=$1 AND rute_id=$2', [req.params.vid, r.id]);
  if (!v || v.status !== 'draf') throw fail(400, 'Hanya versi draf yang bisa diubah. Buat versi baru untuk perubahan tarif.');
  await db.tx(async (t) => {
    await t.query('UPDATE tarif_versi SET tarif_jual_rute=$2, tarif_biaya_rute=$3, berlaku_dari=$4 WHERE id=$1',
      [v.id, num(req.body.tarif_jual_rute) || 0, num(req.body.tarif_biaya_rute) || 0, req.body.berlaku_dari]);
    const drops = await t.many('SELECT id FROM drop_point WHERE rute_id=$1', [r.id]);
    for (const d of drops) {
      const j = num(req.body['jual_' + d.id]), b = num(req.body['biaya_' + d.id]);
      if (j === null && b === null) continue;
      await t.query(`INSERT INTO tarif_drop (tarif_versi_id, drop_point_id, tarif_jual, tarif_biaya) VALUES ($1,$2,$3,$4)
        ON CONFLICT (tarif_versi_id, drop_point_id) DO UPDATE SET tarif_jual=EXCLUDED.tarif_jual, tarif_biaya=EXCLUDED.tarif_biaya`, [v.id, d.id, j || 0, b || 0]);
      const rad = num(req.body['radius_' + d.id]), km = num(req.body['km_' + d.id]);
      await t.query('UPDATE drop_point SET radius_km=COALESCE($2,radius_km), jarak_dari_pool_km=COALESCE($3,jarak_dari_pool_km) WHERE id=$1', [d.id, rad, km]);
    }
  });
  await audit.log(req, { aksi: 'ubah', modul: 'TARIF', entitas: 'tarif_versi', entitasId: v.id, keterangan: `${r.kode} v${v.versi}` });
  req.flash('ok', `Versi ${v.versi} disimpan.`);
  res.redirect(`/master/tarif/${r.id}?versi=${v.id}`);
}));

router.post('/tarif/:id/versi-baru', can('TARIF', 'buat'), h(async (req, res) => {
  const r = await loadRute(req);
  const nv = await db.tx(async (t) => {
    const draf = await t.one("SELECT id FROM tarif_versi WHERE rute_id=$1 AND status='draf'", [r.id]);
    if (draf) throw fail(400, 'Masih ada versi draf. Selesaikan atau aktifkan dulu.');
    const src = await t.one("SELECT * FROM tarif_versi WHERE rute_id=$1 ORDER BY (status='aktif') DESC, versi DESC LIMIT 1", [r.id]);
    const max = await t.one('SELECT COALESCE(MAX(versi),0) m FROM tarif_versi WHERE rute_id=$1', [r.id]);
    const v = await t.one(`INSERT INTO tarif_versi (rute_id, versi, tarif_jual_rute, tarif_biaya_rute, berlaku_dari, status) VALUES ($1,$2,$3,$4,CURRENT_DATE + 1,'draf') RETURNING *`,
      [r.id, max.m + 1, src ? src.tarif_jual_rute : 0, src ? src.tarif_biaya_rute : 0]);
    if (src) await t.query('INSERT INTO tarif_drop (tarif_versi_id, drop_point_id, tarif_jual, tarif_biaya) SELECT $1, drop_point_id, tarif_jual, tarif_biaya FROM tarif_drop WHERE tarif_versi_id=$2', [v.id, src.id]);
    return v;
  });
  req.flash('ok', `Versi ${nv.versi} (draf) dibuat dari versi berlaku. Ubah tarifnya lalu aktifkan.`);
  res.redirect(`/master/tarif/${r.id}?versi=${nv.id}`);
}));

router.post('/tarif/:id/versi/:vid/aktifkan', can('TARIF', 'setujui'), h(async (req, res) => {
  const r = await loadRute(req);
  const v = await db.one("SELECT * FROM tarif_versi WHERE id=$1 AND rute_id=$2 AND status='draf'", [req.params.vid, r.id]);
  if (!v) throw fail(400, 'Versi draf tidak ditemukan.');
  await db.tx(async (t) => {
    const missing = await t.one('SELECT COUNT(*)::int n FROM drop_point d WHERE d.rute_id=$1 AND NOT EXISTS (SELECT 1 FROM tarif_drop td WHERE td.drop_point_id=d.id AND td.tarif_versi_id=$2)', [r.id, v.id]);
    if (missing.n) throw fail(400, `${missing.n} drop point belum punya tarif di versi ini.`);
    await t.query(`UPDATE tarif_versi SET status='arsip', berlaku_sampai=($2::date - 1) WHERE rute_id=$1 AND status='aktif'`, [r.id, v.berlaku_dari]);
    await t.query("UPDATE tarif_versi SET status='aktif' WHERE id=$1", [v.id]);
  });
  await audit.log(req, { aksi: 'setujui', modul: 'TARIF', entitas: 'tarif_versi', entitasId: v.id, keterangan: `${r.kode} v${v.versi} aktif mulai ${v.berlaku_dari}` });
  req.flash('ok', `Versi ${v.versi} aktif mulai ${f.tanggal(v.berlaku_dari)}. Versi sebelumnya diarsipkan.`);
  res.redirect(`/master/tarif/${r.id}?versi=${v.id}`);
}));

// ======================================================================
// Kontrak dedicated
// ======================================================================
router.get('/kontrak', can('KONTRAK'), h(async (req, res) => {
  const rows = await db.many(
    `SELECT k.*, c.nama AS pelanggan, r.kode AS rute_kode, p.kode AS pool_kode, u.no_polisi, d.nama AS pengemudi,
       (SELECT string_agg(j.hari::text, ',' ORDER BY j.hari) FROM jadwal_kontrak j WHERE j.kontrak_id=k.id) AS hari
       FROM kontrak_dedicated k JOIN pelanggan c ON c.id=k.pelanggan_id JOIN rute r ON r.id=k.rute_id JOIN pool p ON p.id=k.pool_id
       LEFT JOIN unit u ON u.id=k.unit_id LEFT JOIN pengemudi d ON d.id=k.pengemudi_id
      WHERE k.pool_id = ANY($1) ORDER BY k.status='aktif' DESC, k.nomor DESC`, [req.poolIds]);
  res.render('master/kontrak_list', { title: 'Kontrak dedicated', rows, HARI });
}));

async function kontrakForm(req) {
  return {
    pelanggan: await db.many('SELECT id, nama FROM pelanggan ORDER BY nama'),
    rute: await db.many("SELECT r.id, r.kode, r.pool_id FROM rute r WHERE r.pool_id = ANY($1) AND r.status='aktif' ORDER BY r.kode", [req.allowedPools]),
    units: await db.many('SELECT id, no_polisi, jenis, pool_id FROM unit WHERE pool_id = ANY($1) ORDER BY no_polisi', [req.allowedPools]),
    drivers: await db.many("SELECT id, nama, pool_id FROM pengemudi WHERE pool_id = ANY($1) AND status='aktif' ORDER BY nama", [req.allowedPools]),
    HARI
  };
}

router.get('/kontrak/baru', can('KONTRAK', 'buat'), h(async (req, res) => {
  res.render('master/kontrak_form', { title: 'Kontrak baru', k: { status: 'draf', min_drop_per_rit: 1, sla_ontime: 95, pool_id: req.activePool || req.allowedPools[0] }, jadwal: [], drops: [], ...(await kontrakForm(req)) });
}));

// Baris drop point standar dari form kontrak; baris tanpa nama penerima diabaikan
function readKontrakDrops(b) {
  const out = [];
  arr(b.kd_nama).forEach((n, i) => {
    const pick = (k) => arr(b[k])[i];
    if (!str(n)) {
      if (str(pick('kd_alamat')) || str(pick('kd_lokasi'))) throw fail(400, `Drop point baris ${i + 1}: isi nama penerima.`);
      return;
    }
    const lokasi = str(pick('kd_lokasi'));
    const loc = parseLokasi(lokasi);
    if (lokasi && loc.lat === null) throw fail(400, `Lokasi ${str(n)} tidak dikenali. Isi "lat,lng" atau tempel link Google Maps.`);
    const mulai = str(pick('kd_mulai')) || '07:00', selesai = str(pick('kd_selesai')) || '11:00';
    if (selesai <= mulai) throw fail(400, `Jendela ${str(n)}: jam selesai harus setelah jam mulai.`);
    out.push({ nama_penerima: str(n), alamat: str(pick('kd_alamat')) || '', lat: loc.lat, lng: loc.lng, pic_penerima: str(pick('kd_pic')) || '',
      jendela_mulai: mulai, jendela_selesai: selesai, koli: num(pick('kd_koli')) || 0, berat_kg: num(pick('kd_berat')) || 0 });
  });
  if (out.length > 30) throw fail(400, 'Maksimal 30 drop point standar per kontrak.');
  return out;
}

async function saveKontrak(req, id) {
  const b = req.body;
  const poolId = Number(b.pool_id);
  assertPool(req, poolId);
  const vals = [str(b.nomor), b.pelanggan_id, poolId, b.rute_id, num(b.unit_id), num(b.pengemudi_id), b.periode_mulai, b.periode_akhir,
    num(b.tarif_rit) || 0, num(b.tarif_drop) || 0, num(b.tarif_drop_tambahan) || 0, num(b.min_drop_per_rit) || 1, num(b.sla_ontime) || 95];
  if (!vals[0]) throw fail(400, 'Nomor kontrak wajib.');
  if (b.periode_akhir < b.periode_mulai) throw fail(400, 'Periode akhir harus setelah periode mulai.');
  const drops = readKontrakDrops(b);
  return db.tx(async (t) => {
    const k = id
      ? await t.one(`UPDATE kontrak_dedicated SET nomor=$2, pelanggan_id=$3, pool_id=$4, rute_id=$5, unit_id=$6, pengemudi_id=$7, periode_mulai=$8, periode_akhir=$9,
          tarif_rit=$10, tarif_drop=$11, tarif_drop_tambahan=$12, min_drop_per_rit=$13, sla_ontime=$14 WHERE id=$1 RETURNING *`, [id, ...vals])
      : await t.one(`INSERT INTO kontrak_dedicated (nomor, pelanggan_id, pool_id, rute_id, unit_id, pengemudi_id, periode_mulai, periode_akhir,
          tarif_rit, tarif_drop, tarif_drop_tambahan, min_drop_per_rit, sla_ontime, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'draf') RETURNING *`, vals);
    await t.query('DELETE FROM jadwal_kontrak WHERE kontrak_id=$1', [k.id]);
    for (const hari of arr(b.hari).map(Number)) {
      await t.query('INSERT INTO jadwal_kontrak (kontrak_id, hari, jam_muat, jumlah_rit) VALUES ($1,$2,$3,$4)', [k.id, hari, b['jam_' + hari] || '06:00', num(b['rit_' + hari]) || 1]);
    }
    await t.query('DELETE FROM kontrak_drop WHERE kontrak_id=$1', [k.id]);
    drops.forEach((d, i) => { d.urutan = i + 1; });
    for (const d of drops) {
      await t.query(`INSERT INTO kontrak_drop (kontrak_id, urutan, nama_penerima, alamat, lat, lng, pic_penerima, jendela_mulai, jendela_selesai, koli, berat_kg)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [k.id, d.urutan, d.nama_penerima, d.alamat, d.lat, d.lng, d.pic_penerima, d.jendela_mulai, d.jendela_selesai, d.koli, d.berat_kg]);
    }
    if (k.status === 'aktif' && !drops.length) throw fail(400, 'Kontrak aktif harus punya minimal satu drop point standar.');
    await audit.log(req, { aksi: id ? 'ubah' : 'buat', modul: 'KONTRAK', entitas: 'kontrak_dedicated', entitasId: k.id, keterangan: k.nomor }, t);
    return k;
  });
}

router.post('/kontrak', can('KONTRAK', 'buat'), h(async (req, res) => {
  const k = await saveKontrak(req, null);
  req.flash('ok', `Kontrak ${k.nomor} disimpan sebagai draf.`);
  res.redirect('/master/kontrak/' + k.id);
}));

// drop standar kontrak + zona tarif yang cocok (dari koordinat)
async function kontrakDrops(k) {
  const rows = await db.many('SELECT * FROM kontrak_drop WHERE kontrak_id=$1 ORDER BY urutan', [k.id]);
  for (const d of rows) {
    d.zona = d.lat !== null ? await require('../services/tarif').findZone(k.pool_id, k.pelanggan_id, d.lat, d.lng, null) : null;
  }
  return rows;
}

async function loadKontrak(req) {
  const k = await db.one(`SELECT k.*, c.nama AS pelanggan, r.kode AS rute_kode, r.nama AS rute_nama, p.kode AS pool_kode, u.no_polisi, d.nama AS pengemudi
     FROM kontrak_dedicated k JOIN pelanggan c ON c.id=k.pelanggan_id JOIN rute r ON r.id=k.rute_id JOIN pool p ON p.id=k.pool_id
     LEFT JOIN unit u ON u.id=k.unit_id LEFT JOIN pengemudi d ON d.id=k.pengemudi_id WHERE k.id=$1`, [req.params.id]);
  if (!k) throw fail(404, 'Kontrak tidak ditemukan.');
  assertPool(req, k.pool_id);
  return k;
}

router.get('/kontrak/:id', can('KONTRAK'), h(async (req, res) => {
  const k = await loadKontrak(req);
  const jadwal = await db.many('SELECT * FROM jadwal_kontrak WHERE kontrak_id=$1 ORDER BY hari', [k.id]);
  const drops = await kontrakDrops(k);
  const orders = await db.many(
    `SELECT o.*, (SELECT COUNT(*)::int FROM order_drop od WHERE od.order_id=o.id) AS drops FROM orders o WHERE o.kontrak_id=$1 ORDER BY o.jadwal_muat DESC LIMIT 15`, [k.id]);
  const month = f.isoDate(new Date()).slice(0, 7) + '-01';
  const recap = await db.one(
    `SELECT COUNT(DISTINCT t.id)::int rit, COUNT(ts.id)::int drops, COUNT(ts.id) FILTER (WHERE ts.tiba <= t.tanggal + od.jendela_selesai)::int tepat
       FROM orders o JOIN order_drop od ON od.order_id=o.id JOIN trip_stop ts ON ts.order_drop_id=od.id JOIN trip t ON t.id=ts.trip_id
      WHERE o.kontrak_id=$1 AND t.tanggal >= $2 AND t.status IN ('berangkat','kembali','ditutup') AND ts.status IN ('terkirim','dengan_catatan')`, [k.id, month]);
  const ritDrops = recap.rit ? recap.drops / recap.rit : 0;
  const tambahan = Math.max(0, recap.drops - recap.rit * k.min_drop_per_rit);
  const nilai = recap.rit * Number(k.tarif_rit) + Math.min(recap.drops, recap.rit * k.min_drop_per_rit) * Number(k.tarif_drop) + tambahan * Number(k.tarif_drop_tambahan);
  res.render('master/kontrak_detail', { title: k.nomor, k, jadwal, drops, orders, recap: { ...recap, ritDrops, tambahan, nilai, ontime: recap.drops ? (100 * recap.tepat) / recap.drops : null }, HARI });
}));

router.get('/kontrak/:id/ubah', can('KONTRAK', 'ubah'), h(async (req, res) => {
  const k = await loadKontrak(req);
  const jadwal = await db.many('SELECT * FROM jadwal_kontrak WHERE kontrak_id=$1', [k.id]);
  const drops = await db.many('SELECT * FROM kontrak_drop WHERE kontrak_id=$1 ORDER BY urutan', [k.id]);
  res.render('master/kontrak_form', { title: 'Ubah ' + k.nomor, k, jadwal, drops, ...(await kontrakForm(req)) });
}));

router.post('/kontrak/:id', can('KONTRAK', 'ubah'), h(async (req, res) => {
  const k = await loadKontrak(req);
  await saveKontrak(req, k.id);
  req.flash('ok', 'Kontrak disimpan.');
  res.redirect('/master/kontrak/' + k.id);
}));

router.post('/kontrak/:id/status', can('KONTRAK', 'setujui'), h(async (req, res) => {
  const k = await loadKontrak(req);
  const next = { aktifkan: 'aktif', akhiri: 'berakhir', konfirmasi: 'menunggu_konfirmasi' }[req.body.aksi];
  if (!next) throw fail(400, 'Aksi tidak dikenal.');
  if (next === 'aktif') {
    const j = await db.one('SELECT COUNT(*)::int n FROM jadwal_kontrak WHERE kontrak_id=$1', [k.id]);
    if (!j.n) throw fail(400, 'Isi jadwal mingguan sebelum mengaktifkan kontrak.');
    const d = await db.one('SELECT COUNT(*)::int n FROM kontrak_drop WHERE kontrak_id=$1', [k.id]);
    if (!d.n) throw fail(400, 'Isi drop point standar sebelum mengaktifkan kontrak.');
  }
  await db.query('UPDATE kontrak_dedicated SET status=$2 WHERE id=$1', [k.id, next]);
  await audit.log(req, { aksi: 'setujui', modul: 'KONTRAK', entitas: 'kontrak_dedicated', entitasId: k.id, keterangan: `${k.nomor} → ${next}` });
  req.flash('ok', `Kontrak ${k.nomor}: ${f.statusLabel(next)}.`);
  res.redirect('/master/kontrak/' + k.id);
}));

router.post('/kontrak/:id/generate', can('ORDER', 'buat'), h(async (req, res) => {
  const k = await loadKontrak(req);
  if (k.status !== 'aktif') throw fail(400, 'Kontrak belum aktif.');
  const made = await kontrakSvc.generateForDate(req.body.tanggal, k.id);
  for (const o of made) await audit.log(req, { aksi: 'buat', modul: 'ORDER', entitas: 'orders', entitasId: o.id, keterangan: 'Order dedicated ' + o.no_order });
  req.flash(made.length ? 'ok' : 'warn', made.length ? `Order ${made.map((o) => o.no_order).join(', ')} dibuat.` : 'Tidak ada order baru: tidak ada jadwal di tanggal itu atau order sudah dibuat.');
  res.redirect('/master/kontrak/' + k.id);
}));

// ======================================================================
// CRUD generik
// ======================================================================
const poolOpts = async (req) => (await db.many('SELECT id, kode, nama FROM pool WHERE id = ANY($1) ORDER BY kode', [req.allowedPools])).map((p) => [p.id, `${p.kode} · ${p.nama}`]);
const branchOpts = async () => (await db.many('SELECT id, kode, nama FROM branch ORDER BY nama')).map((b) => [b.id, `${b.kode} · ${b.nama}`]);

const ENTITIES = {
  pelanggan: {
    modul: 'PELANGGAN', table: 'pelanggan', title: 'Pelanggan', single: 'pelanggan', order: 'nama',
    search: ['kode', 'nama', 'kontak'],
    fields: [
      { name: 'kode', label: 'Kode', required: true, upper: true },
      { name: 'nama', label: 'Nama', required: true },
      { name: 'alamat', label: 'Alamat penagihan', type: 'textarea', required: true },
      { name: 'kontak', label: 'Kontak (nama · telepon)', required: true },
      { name: 'batas_kredit', label: 'Batas kredit (Rp)', type: 'number' },
      { name: 'top_hari', label: 'TOP (hari)', type: 'number', required: true },
      { name: 'siklus_tagih', label: 'Siklus tagih', type: 'select', options: async () => [['mingguan', 'Mingguan'], ['dua_mingguan', 'Dua mingguan'], ['bulanan', 'Bulanan']] }
    ],
    list: [['kode', 'Kode', 'mono'], ['nama', 'Nama'], ['kontak', 'Kontak'], ['top_hari', 'TOP', 'r'], ['batas_kredit', 'Batas kredit', 'rp']]
  },
  unit: {
    modul: 'UNIT', table: 'unit', title: 'Unit & dokumen', single: 'unit', order: 'no_polisi', scope: 'pool_id',
    search: ['no_polisi', 'jenis'],
    fields: [
      { name: 'pool_id', label: 'Pool', type: 'select', required: true, options: poolOpts },
      { name: 'no_polisi', label: 'Nomor polisi', required: true, upper: true },
      { name: 'jenis', label: 'Jenis', type: 'select', required: true, options: async () => JENIS_KENDARAAN.map((j) => [j, j]) },
      { name: 'kapasitas_kg', label: 'Kapasitas (kg)', type: 'number', required: true },
      { name: 'kapasitas_m3', label: 'Kapasitas (m³)', type: 'number', required: true },
      { name: 'odometer', label: 'Odometer (km)', type: 'number', required: true },
      { name: 'interval_servis_km', label: 'Interval servis (km)', type: 'number', required: true },
      { name: 'status', label: 'Status', type: 'select', options: async () => [['siap', 'Siap'], ['servis', 'Servis'], ['diblokir', 'Diblokir']], help: 'Status "jalan" diatur otomatis oleh trip.' }
    ],
    list: [['foto_utama_id', 'Foto', 'foto'], ['no_polisi', 'Nomor polisi', 'b'], ['pool_kode', 'Pool'], ['jenis', 'Jenis'], ['kapasitas_kg', 'Kapasitas kg', 'r'], ['odometer', 'Odometer', 'r'], ['dok_min', 'Dokumen terdekat', 'date'], ['status', 'Status', 'status']],
    select: `SELECT x.*, p.kode AS pool_kode, (SELECT MIN(berlaku_sampai) FROM dokumen_unit d WHERE d.unit_id=x.id) AS dok_min,
      (SELECT id FROM foto_unit fu WHERE fu.unit_id=x.id AND fu.utama) AS foto_utama_id FROM unit x JOIN pool p ON p.id=x.pool_id`
  },
  pengemudi: {
    modul: 'PENGEMUDI', table: 'pengemudi', title: 'Pengemudi', single: 'pengemudi', order: 'nama', scope: 'pool_id',
    search: ['nama', 'no_whatsapp'],
    fields: [
      { name: 'pool_id', label: 'Pool', type: 'select', required: true, options: poolOpts },
      { name: 'nama', label: 'Nama', required: true },
      { name: 'no_whatsapp', label: 'Nomor WhatsApp', required: true, help: 'Dipakai untuk notifikasi penugasan dan login aplikasi pengemudi. Format 08xxxxxxxxxx.' },
      { name: 'sim_golongan', label: 'Golongan SIM', required: true },
      { name: 'sim_berlaku', label: 'SIM berlaku sampai', type: 'date', required: true },
      { name: 'unit_tetap_id', label: 'Unit tetap (opsional)', type: 'select', options: async (req) => [['', '—'], ...(await db.many('SELECT id, no_polisi FROM unit WHERE pool_id = ANY($1) ORDER BY no_polisi', [req.allowedPools])).map((u) => [u.id, u.no_polisi])] },
      { name: 'status', label: 'Status', type: 'select', options: async () => [['aktif', 'Aktif'], ['cuti', 'Cuti'], ['nonaktif', 'Nonaktif']] }
    ],
    list: [['nama', 'Nama', 'b'], ['pool_kode', 'Pool'], ['no_whatsapp', 'WhatsApp', 'mono'], ['sim_golongan', 'SIM'], ['sim_berlaku', 'SIM berlaku', 'date'], ['status', 'Status', 'status']],
    select: `SELECT x.*, p.kode AS pool_kode FROM pengemudi x JOIN pool p ON p.id=x.pool_id`
  },
  branch: {
    modul: 'BRANCH', table: 'branch', title: 'Branch', single: 'branch', order: 'nama',
    search: ['kode', 'nama', 'pic'],
    fields: [
      { name: 'kode', label: 'Kode', required: true, upper: true },
      { name: 'nama', label: 'Nama (provinsi)', required: true },
      { name: 'alamat', label: 'Alamat', type: 'textarea', required: true },
      { name: 'pic', label: 'PIC', required: true },
      { name: 'email', label: 'Email', type: 'email' },
      { name: 'telp', label: 'No. Telp' }
    ],
    list: [['kode', 'Kode', 'mono'], ['nama', 'Nama', 'b'], ['alamat', 'Alamat'], ['pic', 'PIC'], ['email', 'Email'], ['telp', 'No. Telp', 'mono']]
  },
  pool: {
    modul: 'POOL', table: 'pool', title: 'Pool', single: 'pool', order: 'kode', scope: 'id',
    search: ['kode', 'nama', 'pic'],
    fields: [
      { name: 'kode', label: 'Kode', required: true, upper: true },
      { name: 'nama', label: 'Nama', required: true },
      { name: 'branch_id', label: 'Branch', type: 'select', required: true, options: branchOpts },
      { name: 'alamat', label: 'Alamat', type: 'textarea', required: true },
      { name: 'pic', label: 'PIC', required: true },
      { name: 'email', label: 'Email', type: 'email' },
      { name: 'telp', label: 'No. Telp' },
      { name: 'status', label: 'Status', type: 'select', options: async () => [['aktif', 'Aktif'], ['nonaktif', 'Nonaktif']] }
    ],
    list: [['kode', 'Kode', 'mono'], ['nama', 'Nama', 'b'], ['branch_nama', 'Branch'], ['alamat', 'Alamat'], ['pic', 'PIC'], ['telp', 'No. Telp', 'mono'], ['status', 'Status', 'status']],
    select: `SELECT x.*, b.nama AS branch_nama FROM pool x JOIN branch b ON b.id=x.branch_id`
  }
};

function entity(req) {
  const e = ENTITIES[req.params.key];
  if (!e) throw fail(404, 'Halaman tidak ditemukan.');
  return e;
}
function guard(aksi) {
  return (req, res, next) => {
    const e = ENTITIES[req.params.key];
    if (!e) return next(fail(404, 'Halaman tidak ditemukan.'));
    return can(e.modul, aksi)(req, res, next);
  };
}
async function withOptions(e, req) {
  const fields = [];
  for (const fd of e.fields) fields.push({ ...fd, opts: fd.options ? await fd.options(req) : null });
  return fields;
}
function scopeWhere(e, req, params) {
  if (!e.scope) return 'TRUE';
  // pool baru (scope id) hanya untuk lingkup "semua"; daftar pool dibatasi lingkup
  params.push(e.scope === 'id' ? req.allowedPools : req.poolIds);
  return `x.${e.scope} = ANY($${params.length})`;
}

router.get('/:key', guard('lihat'), h(async (req, res) => {
  const e = entity(req);
  const q = str(req.query.q);
  const params = [];
  let where = scopeWhere(e, req, params);
  if (q) { params.push('%' + q + '%'); where += ` AND (${e.search.map((c) => `x.${c}::text ILIKE $${params.length}`).join(' OR ')})`; }
  const rows = await db.many(`${e.select || `SELECT x.* FROM ${e.table} x`} WHERE ${where} ORDER BY x.${e.order} LIMIT 300`, params);
  res.render('master/crud_list', { title: e.title, e, key: req.params.key, rows, q });
}));

router.get('/:key/baru', guard('buat'), h(async (req, res) => {
  const e = entity(req);
  if (req.params.key === 'pool' && req.user.lingkup !== 'semua') throw fail(403, 'Pool baru hanya bisa dibuat pengguna dengan lingkup semua branch.');
  res.render('master/crud_form', { title: `Tambah ${e.single}`, e, key: req.params.key, row: { status: 'aktif', pool_id: req.activePool }, fields: await withOptions(e, req), extra: null });
}));

function readFields(e, body) {
  const vals = {};
  for (const fd of e.fields) {
    let v = body[fd.name];
    v = fd.type === 'number' ? num(v) : str(v);
    if (fd.upper && v) v = v.toUpperCase();
    if (fd.required && (v === null || v === undefined)) throw fail(400, `${fd.label} wajib diisi.`);
    vals[fd.name] = v;
  }
  return vals;
}
function friendlyDbError(err) {
  if (err.code === '23505') return fail(400, 'Data dengan kode/nomor yang sama sudah ada.');
  if (err.code === '23503') return fail(400, 'Data ini masih dipakai di transaksi lain sehingga tidak bisa dihapus/diubah. Nonaktifkan saja.');
  if (err.code === '23514') return fail(400, 'Isian tidak sesuai aturan data.');
  return err;
}

router.post('/:key', guard('buat'), h(async (req, res) => {
  const e = entity(req);
  const vals = readFields(e, req.body);
  if (vals.pool_id) assertPool(req, vals.pool_id);
  if (req.params.key === 'pool' && req.user.lingkup !== 'semua') throw fail(403, 'Pool baru hanya bisa dibuat pengguna dengan lingkup semua branch.');
  const cols = Object.keys(vals);
  let row;
  try {
    row = await db.one(`INSERT INTO ${e.table} (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`, cols.map((c) => vals[c]));
  } catch (err) { throw friendlyDbError(err); }
  await audit.log(req, { aksi: 'buat', modul: e.modul, entitas: e.table, entitasId: row.id, baru: vals });
  req.flash('ok', `${e.title} disimpan.`);
  res.redirect(`/master/${req.params.key}/${row.id}`);
}));

async function loadRow(e, req) {
  const params = [req.params.id];
  const row = await db.one(`${e.select || `SELECT x.* FROM ${e.table} x`} WHERE x.id=$1`, params);
  if (!row) throw fail(404, 'Data tidak ditemukan.');
  if (e.scope) assertPool(req, row[e.scope]);
  return row;
}

router.get('/:key/:id', guard('lihat'), h(async (req, res) => {
  const e = entity(req);
  const row = await loadRow(e, req);
  let extra = null;
  if (req.params.key === 'unit') {
    extra = {
      dokumen: await db.many('SELECT * FROM dokumen_unit WHERE unit_id=$1 ORDER BY berlaku_sampai', [row.id]),
      trips: await db.many("SELECT id, no_trip, tanggal, status FROM trip WHERE unit_id=$1 ORDER BY tanggal DESC LIMIT 8", [row.id]),
      wo: await db.many('SELECT * FROM work_order WHERE unit_id=$1 ORDER BY jadwal DESC LIMIT 8', [row.id]),
      foto: await db.many(`SELECT id, sisi, keterangan, utama, nama_file, ukuran, diunggah_at FROM foto_unit WHERE unit_id=$1
        ORDER BY utama DESC, array_position(ARRAY['depan','kanan','kiri','belakang','kabin','bak','lainnya']::varchar[], sisi), id`, [row.id]),
      fotoAccept: upload.ACCEPT_IMG, fotoMaxMb: upload.MAX_MB, FOTO_SISI
    };
  }
  if (req.params.key === 'pengemudi') {
    extra = { trips: await db.many("SELECT id, no_trip, tanggal, status FROM trip WHERE pengemudi_id=$1 ORDER BY tanggal DESC LIMIT 10", [row.id]) };
  }
  res.render('master/crud_form', { title: `${e.title}`, e, key: req.params.key, row, fields: await withOptions(e, req), extra });
}));

router.post('/:key/:id', guard('ubah'), h(async (req, res) => {
  const e = entity(req);
  const old = await loadRow(e, req);
  const vals = readFields(e, req.body);
  if (vals.pool_id) assertPool(req, vals.pool_id);
  if (req.params.key === 'unit' && old.status === 'jalan') vals.status = 'jalan';
  const cols = Object.keys(vals);
  try {
    await db.query(`UPDATE ${e.table} SET ${cols.map((c, i) => `${c}=$${i + 2}`).join(', ')} WHERE id=$1`, [old.id, ...cols.map((c) => vals[c])]);
  } catch (err) { throw friendlyDbError(err); }
  await audit.log(req, { aksi: 'ubah', modul: e.modul, entitas: e.table, entitasId: old.id, lama: Object.fromEntries(cols.map((c) => [c, old[c]])), baru: vals });
  req.flash('ok', 'Perubahan disimpan.');
  res.redirect(`/master/${req.params.key}/${old.id}`);
}));

router.post('/:key/:id/hapus', guard('hapus'), h(async (req, res) => {
  const e = entity(req);
  const old = await loadRow(e, req);
  try { await db.query(`DELETE FROM ${e.table} WHERE id=$1`, [old.id]); } catch (err) { throw friendlyDbError(err); }
  await audit.log(req, { aksi: 'hapus', modul: e.modul, entitas: e.table, entitasId: old.id, lama: old });
  req.flash('ok', `${e.title} dihapus.`);
  res.redirect(`/master/${req.params.key}`);
}));

// foto unit
const FOTO_SISI = [['depan', 'Depan'], ['kanan', 'Samping kanan'], ['kiri', 'Samping kiri'], ['belakang', 'Belakang'], ['kabin', 'Kabin'], ['bak', 'Bak / box'], ['lainnya', 'Lainnya']];
const FOTO_MAKS = 12;

router.post('/unit/:id/foto', can('UNIT', 'ubah'), upload.accept, h(async (req, res) => {
  const u = await loadRow(ENTITIES.unit, req);
  const files = (req.files || []).filter((x) => x.fieldname === 'foto');
  if (!files.length) throw fail(400, 'Pilih foto unit yang akan diunggah.');
  if (files.length !== (req.files || []).length) throw fail(400, 'File tidak dikenali.');
  const sisi = FOTO_SISI.some((x) => x[0] === req.body.sisi) ? req.body.sisi : 'lainnya';
  const ket = (str(req.body.keterangan) || '').slice(0, 150) || null;
  const saved = upload.inspect(files, { images: true }).map(upload.save);
  try {
    await db.tx(async (t) => {
      const ada = Number((await t.one('SELECT COUNT(*) n FROM foto_unit WHERE unit_id=$1', [u.id])).n);
      if (ada + saved.length > FOTO_MAKS) throw fail(400, `Maksimal ${FOTO_MAKS} foto per unit. Sudah ada ${ada}.`);
      const punyaUtama = Number((await t.one('SELECT COUNT(*) n FROM foto_unit WHERE unit_id=$1 AND utama', [u.id])).n) > 0;
      for (const [i, x] of saved.entries()) {
        await t.query(`INSERT INTO foto_unit (unit_id, sisi, keterangan, utama, nama_file, file_key, mime, ukuran, sha256, diunggah_oleh)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [u.id, sisi, ket, !punyaUtama && i === 0, x.nama_file, x.file_key, x.mime, x.ukuran, x.sha256, req.user.id]);
      }
    });
  } catch (e) { saved.forEach((x) => upload.remove(x.file_key)); throw e; }
  await audit.log(req, { aksi: 'ubah', modul: 'UNIT', entitas: 'foto_unit', entitasId: u.id, keterangan: `${u.no_polisi}: unggah ${saved.length} foto (${sisi})` });
  req.flash('ok', `${saved.length} foto unit diunggah.`);
  res.redirect('/master/unit/' + u.id + '#foto');
}));

async function loadFoto(req) {
  const u = await loadRow(ENTITIES.unit, req);
  const ft = await db.one('SELECT * FROM foto_unit WHERE id=$1 AND unit_id=$2', [req.params.fid, u.id]);
  if (!ft) throw fail(404, 'Foto tidak ditemukan.');
  return { u, ft };
}

router.get('/unit/:id/foto/:fid', can('UNIT'), h(async (req, res) => {
  const { ft } = await loadFoto(req);
  res.set({
    'Content-Type': ft.mime,
    'Content-Disposition': `${req.query.unduh ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(ft.nama_file)}`,
    'Cache-Control': 'private, max-age=86400',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
  });
  res.sendFile(upload.fullPath(ft.file_key), (err) => { if (err && !res.headersSent) res.status(404).type('text').send('File foto tidak ada di penyimpanan.'); });
}));

router.post('/unit/:id/foto/:fid/utama', can('UNIT', 'ubah'), h(async (req, res) => {
  const { u, ft } = await loadFoto(req);
  await db.tx(async (t) => {
    await t.query('UPDATE foto_unit SET utama=false WHERE unit_id=$1 AND utama', [u.id]);
    await t.query('UPDATE foto_unit SET utama=true WHERE id=$1', [ft.id]);
  });
  req.flash('ok', 'Foto utama unit diganti.');
  res.redirect('/master/unit/' + u.id + '#foto');
}));

router.post('/unit/:id/foto/:fid/hapus', can('UNIT', 'ubah'), h(async (req, res) => {
  const { u, ft } = await loadFoto(req);
  await db.tx(async (t) => {
    await t.query('DELETE FROM foto_unit WHERE id=$1', [ft.id]);
    if (ft.utama) await t.query('UPDATE foto_unit SET utama=true WHERE id=(SELECT id FROM foto_unit WHERE unit_id=$1 ORDER BY id LIMIT 1)', [u.id]);
  });
  upload.remove(ft.file_key);
  await audit.log(req, { aksi: 'hapus', modul: 'UNIT', entitas: 'foto_unit', entitasId: ft.id, keterangan: `${u.no_polisi}: hapus foto ${ft.nama_file}` });
  req.flash('ok', 'Foto dihapus.');
  res.redirect('/master/unit/' + u.id + '#foto');
}));

// dokumen unit
router.post('/unit/:id/dokumen', can('UNIT', 'ubah'), h(async (req, res) => {
  const u = await loadRow(ENTITIES.unit, req);
  const ids = arr(req.body.dok_id);
  await db.tx(async (t) => {
    for (const [i, id] of ids.entries()) {
      const nomor = str(arr(req.body.dok_nomor)[i]), tgl = str(arr(req.body.dok_berlaku)[i]);
      if (id === 'baru') {
        const jenis = str(arr(req.body.dok_jenis)[i]);
        if (jenis && nomor && tgl) await t.query('INSERT INTO dokumen_unit (unit_id, jenis, nomor, berlaku_sampai) VALUES ($1,$2,$3,$4)', [u.id, jenis, nomor, tgl]);
      } else if (nomor && tgl) {
        await t.query('UPDATE dokumen_unit SET nomor=$3, berlaku_sampai=$4 WHERE id=$1 AND unit_id=$2', [id, u.id, nomor, tgl]);
      }
    }
  });
  await jobs.blockExpiredDocs();
  await audit.log(req, { aksi: 'ubah', modul: 'UNIT', entitas: 'dokumen_unit', entitasId: u.id, keterangan: 'Dokumen ' + u.no_polisi });
  req.flash('ok', 'Dokumen disimpan. Status blokir unit diperbarui otomatis.');
  res.redirect('/master/unit/' + u.id);
}));

router.post('/pengemudi/:id/reset-perangkat', can('PENGEMUDI', 'ubah'), h(async (req, res) => {
  const d = await loadRow(ENTITIES.pengemudi, req);
  await db.query('UPDATE pengemudi SET pin_hash=NULL, perangkat_id=NULL WHERE id=$1', [d.id]);
  await db.query("UPDATE perangkat_dipercaya SET status='dicabut' WHERE aktor_jenis='pengemudi' AND aktor_id=$1", [d.id]);
  await db.query("UPDATE sesi_login SET status='dicabut', berakhir=now() WHERE aktor_jenis='pengemudi' AND aktor_id=$1 AND status='aktif'", [d.id]);
  await audit.log(req, { aksi: 'ubah', modul: 'PENGEMUDI', entitas: 'pengemudi', entitasId: d.id, keterangan: 'Reset perangkat & PIN ' + d.nama });
  req.flash('ok', 'Perangkat dan PIN pengemudi direset. Pengemudi perlu login ulang dengan OTP WhatsApp.');
  res.redirect('/master/pengemudi/' + d.id);
}));

module.exports = router;
