const express = require('express');
const db = require('../db');
const audit = require('../lib/audit');
const orderSvc = require('../services/order');
const f = require('../lib/format');
const { h, fail, num, str, arr } = require('../lib/http');
const { can, assertPool } = require('../middleware/auth');

const router = express.Router();
const JENIS_KENDARAAN = ['Engkel Box', 'CDD Box', 'CDD Bak', 'Fuso Box'];

// "lat,lng" atau link Google Maps -> {lat,lng}
function parseLokasi(v) {
  if (!v) return { lat: null, lng: null };
  const s = decodeURIComponent(String(v));
  const m = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || s.match(/[?&](?:q|query|ll)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/) || s.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!m) return { lat: null, lng: null };
  const lat = Number(m[1]), lng = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return { lat: null, lng: null };
  return { lat, lng };
}

function readDrops(body) {
  const nama = arr(body.drop_nama);
  const out = [];
  nama.forEach((n, i) => {
    if (!str(n)) return;
    const pick = (k) => arr(body[k])[i];
    const loc = parseLokasi(pick('drop_lokasi'));
    out.push({
      nama_penerima: str(n), alamat: str(pick('drop_alamat')) || '', lat: loc.lat, lng: loc.lng, lokasi_input: str(pick('drop_lokasi')),
      pic_penerima: str(pick('drop_pic')) || '', jendela_mulai: str(pick('drop_mulai')) || '08:00', jendela_selesai: str(pick('drop_selesai')) || '17:00',
      koli: num(pick('drop_koli')) || 0, berat_kg: num(pick('drop_berat')) || 0, volume_m3: num(pick('drop_volume'))
    });
  });
  return out;
}

async function formData(req) {
  const pelanggan = await db.many('SELECT id, kode, nama FROM pelanggan ORDER BY nama');
  const kontrak = await db.many("SELECT k.id, k.nomor, k.pelanggan_id, k.pool_id, c.nama AS pelanggan FROM kontrak_dedicated k JOIN pelanggan c ON c.id=k.pelanggan_id WHERE k.status='aktif' AND k.pool_id = ANY($1) ORDER BY k.nomor", [req.allowedPools]);
  return { pelanggan, kontrak, jenisKendaraan: JENIS_KENDARAAN };
}

router.get('/', can('ORDER'), h(async (req, res) => {
  const st = str(req.query.status);
  const q = str(req.query.q);
  const tgl = str(req.query.tanggal);
  const rows = await db.many(
    `SELECT o.*, c.nama AS pelanggan, p.kode AS pool_kode,
       (SELECT COUNT(*)::int FROM order_drop od WHERE od.order_id=o.id) AS drops,
       (SELECT COALESCE(SUM(koli),0)::int FROM order_drop od WHERE od.order_id=o.id) AS koli,
       (SELECT COALESCE(SUM(tarif_drop),0) FROM order_drop od WHERE od.order_id=o.id) AS nilai
       FROM orders o JOIN pelanggan c ON c.id=o.pelanggan_id JOIN pool p ON p.id=o.pool_id
      WHERE o.pool_id = ANY($1) AND ($2::text IS NULL OR o.status=$2)
        AND ($3::text IS NULL OR o.no_order ILIKE '%'||$3||'%' OR c.nama ILIKE '%'||$3||'%' OR o.no_po ILIKE '%'||$3||'%')
        AND ($4::date IS NULL OR o.jadwal_muat::date=$4)
      ORDER BY o.jadwal_muat DESC, o.id DESC LIMIT 200`, [req.poolIds, st, q, tgl]);
  const counts = await db.many('SELECT status, COUNT(*)::int n FROM orders WHERE pool_id = ANY($1) GROUP BY status', [req.poolIds]);
  res.render('order/list', { title: 'Order masuk', rows, counts, st, q, tgl });
}));

router.get('/baru', can('ORDER', 'buat'), h(async (req, res) => {
  const besok = new Date(); besok.setDate(besok.getDate() + 1);
  res.render('order/form', {
    title: 'Order baru', o: { pool_id: req.activePool || req.allowedPools[0], tipe: 'biasa', jadwal_tgl: f.isoDate(besok), jadwal_jam: '06:00', jenis_kendaraan: 'CDD Box' },
    drops: [], ...(await formData(req))
  });
}));

async function saveOrder(req, id) {
  const b = req.body;
  const poolId = Number(b.pool_id);
  assertPool(req, poolId);
  const drops = readDrops(b);
  if (!drops.length) throw fail(400, 'Isi minimal satu drop point.');
  if (!str(b.pelanggan_id)) throw fail(400, 'Pilih pelanggan.');
  const tipe = b.tipe === 'dedicated' ? 'dedicated' : 'biasa';
  if (tipe === 'dedicated' && !str(b.kontrak_id)) throw fail(400, 'Order dedicated harus memilih kontrak.');
  return db.tx(async (t) => {
    const jadwal = `${b.jadwal_tgl} ${b.jadwal_jam || '06:00'}`;
    let order;
    const fields = [poolId, b.pelanggan_id, tipe === 'dedicated' ? b.kontrak_id : null, tipe, str(b.no_po), jadwal, str(b.lokasi_muat) || '', str(b.jenis_barang) || '', b.jenis_kendaraan, str(b.catatan)];
    if (id) {
      order = await t.one(
        `UPDATE orders SET pool_id=$2, pelanggan_id=$3, kontrak_id=$4, tipe=$5, no_po=$6, jadwal_muat=$7, lokasi_muat=$8, jenis_barang=$9, jenis_kendaraan=$10, catatan=$11
          WHERE id=$1 RETURNING *`, [id, ...fields]);
      await t.query('DELETE FROM order_drop WHERE order_id=$1', [id]);
    } else {
      const pool = await t.one('SELECT kode FROM pool WHERE id=$1', [poolId]);
      const no = await db.nextNumber(t, 'orders', 'no_order', `ORD-${pool.kode}-${String(b.jadwal_tgl).slice(2).replace(/-/g, '')}-`);
      order = await t.one(
        `INSERT INTO orders (no_order, pool_id, pelanggan_id, kontrak_id, tipe, no_po, jadwal_muat, lokasi_muat, jenis_barang, jenis_kendaraan, catatan, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [no, ...fields, req.user.id]);
    }
    for (const d of drops) {
      const z = await orderSvc.resolveDrop(t, order, d);
      await t.query(
        `INSERT INTO order_drop (order_id, drop_point_id, nama_penerima, alamat, lat, lng, pic_penerima, jendela_mulai, jendela_selesai, koli, berat_kg, volume_m3, tarif_drop)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [order.id, z.drop_point_id, d.nama_penerima, d.alamat, d.lat, d.lng, d.pic_penerima, d.jendela_mulai, d.jendela_selesai, d.koli, d.berat_kg, d.volume_m3, z.tarif_drop]);
    }
    await audit.log(req, { aksi: id ? 'ubah' : 'buat', modul: 'ORDER', entitas: 'orders', entitasId: order.id, keterangan: order.no_order }, t);
    return order;
  });
}

router.post('/', can('ORDER', 'buat'), h(async (req, res) => {
  const o = await saveOrder(req, null);
  req.flash('ok', `Order ${o.no_order} dibuat. Periksa hasil validasi lalu konfirmasi.`);
  res.redirect('/order/' + o.id);
}));

async function loadOrder(req) {
  const o = await db.one('SELECT * FROM orders WHERE id=$1', [req.params.id]);
  if (!o) throw fail(404, 'Order tidak ditemukan.');
  assertPool(req, o.pool_id);
  return o;
}

router.get('/:id', can('ORDER'), h(async (req, res) => {
  await loadOrder(req);
  const v = await orderSvc.checks(req.params.id);
  const detail = await db.one(
    `SELECT o.*, c.nama AS pelanggan, c.kontak, p.kode AS pool_kode, p.nama AS pool_nama, k.nomor AS kontrak_nomor, u.nama AS dibuat_oleh
       FROM orders o JOIN pelanggan c ON c.id=o.pelanggan_id JOIN pool p ON p.id=o.pool_id
       LEFT JOIN kontrak_dedicated k ON k.id=o.kontrak_id LEFT JOIN pengguna_akses u ON u.id=o.created_by WHERE o.id=$1`, [req.params.id]);
  const drops = await db.many(
    `SELECT od.*, dp.nama_zona, r.kode AS rute_kode, t.no_trip, t.id AS trip_id, ts.status AS stop_status, sa.no_sa
       FROM order_drop od LEFT JOIN drop_point dp ON dp.id=od.drop_point_id LEFT JOIN rute r ON r.id=dp.rute_id
       LEFT JOIN trip_stop ts ON ts.order_drop_id=od.id LEFT JOIN trip t ON t.id=ts.trip_id
       LEFT JOIN surat_angkut sa ON sa.trip_stop_id=ts.id
      WHERE od.order_id=$1 ORDER BY od.id`, [req.params.id]);
  res.render('order/detail', { title: detail.no_order, o: detail, drops, v });
}));

router.get('/:id/ubah', can('ORDER', 'ubah'), h(async (req, res) => {
  const o = await loadOrder(req);
  if (!['baru', 'menunggu_klarifikasi'].includes(o.status)) throw fail(400, 'Order yang sudah dikonfirmasi tidak bisa diubah.');
  const drops = await db.many('SELECT * FROM order_drop WHERE order_id=$1 ORDER BY id', [o.id]);
  drops.forEach((d) => { d.lokasi_input = d.lat !== null ? `${d.lat},${d.lng}` : ''; });
  const jm = new Date(o.jadwal_muat);
  res.render('order/form', { title: 'Ubah ' + o.no_order, o: { ...o, jadwal_tgl: f.isoDate(jm), jadwal_jam: f.jam(jm) }, drops, ...(await formData(req)) });
}));

router.post('/:id', can('ORDER', 'ubah'), h(async (req, res) => {
  const o = await loadOrder(req);
  if (!['baru', 'menunggu_klarifikasi'].includes(o.status)) throw fail(400, 'Order yang sudah dikonfirmasi tidak bisa diubah.');
  await saveOrder(req, o.id);
  req.flash('ok', 'Order disimpan.');
  res.redirect('/order/' + o.id);
}));

router.post('/:id/konfirmasi', can('ORDER', 'ubah'), h(async (req, res) => {
  const o = await loadOrder(req);
  if (!['baru', 'menunggu_klarifikasi'].includes(o.status)) throw fail(400, 'Status order tidak bisa dikonfirmasi.');
  const v = await orderSvc.checks(o.id);
  if (!v.ok) throw fail(400, 'Validasi belum lolos: ' + v.checks.filter((c) => !c.ok && !c.warn).map((c) => c.label).join(', '));
  await db.query("UPDATE orders SET status='dikonfirmasi' WHERE id=$1", [o.id]);
  await audit.log(req, { aksi: 'konfirmasi', modul: 'ORDER', entitas: 'orders', entitasId: o.id, keterangan: o.no_order });
  req.flash('ok', `${o.no_order} dikonfirmasi dan siap direncanakan.`);
  res.redirect('/order/' + o.id);
}));

router.post('/:id/klarifikasi', can('ORDER', 'ubah'), h(async (req, res) => {
  const o = await loadOrder(req);
  await db.query("UPDATE orders SET status='menunggu_klarifikasi', catatan=concat_ws(E'\\n', catatan, $2::text) WHERE id=$1", [o.id, 'Klarifikasi: ' + (str(req.body.catatan) || '-')]);
  await audit.log(req, { aksi: 'ubah', modul: 'ORDER', entitas: 'orders', entitasId: o.id, keterangan: 'Minta klarifikasi' });
  req.flash('ok', 'Order ditandai menunggu klarifikasi pelanggan.');
  res.redirect('/order/' + o.id);
}));

router.post('/:id/tolak', can('ORDER', 'ubah'), h(async (req, res) => {
  const o = await loadOrder(req);
  if (!['baru', 'menunggu_klarifikasi', 'dikonfirmasi'].includes(o.status)) throw fail(400, 'Order yang sudah masuk trip tidak bisa ditolak.');
  await db.query("UPDATE orders SET status='ditolak', catatan=concat_ws(E'\\n', catatan, $2::text) WHERE id=$1", [o.id, 'Ditolak: ' + (str(req.body.catatan) || '-')]);
  await audit.log(req, { aksi: 'tolak', modul: 'ORDER', entitas: 'orders', entitasId: o.id, keterangan: o.no_order });
  req.flash('ok', 'Order ditolak.');
  res.redirect('/order/' + o.id);
}));

router.post('/:id/hapus', can('ORDER', 'hapus'), h(async (req, res) => {
  const o = await loadOrder(req);
  if (o.status !== 'baru') throw fail(400, 'Hanya order berstatus Baru yang bisa dihapus.');
  await db.query('DELETE FROM orders WHERE id=$1', [o.id]);
  await audit.log(req, { aksi: 'hapus', modul: 'ORDER', entitas: 'orders', entitasId: o.id, keterangan: o.no_order, lama: o });
  req.flash('ok', `${o.no_order} dihapus.`);
  res.redirect('/order');
}));

module.exports = router;
module.exports.parseLokasi = parseLokasi;
