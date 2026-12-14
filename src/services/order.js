const db = require('../db');
const tarif = require('./tarif');
const f = require('../lib/format');

// Pemeriksaan validasi order (dipakai di halaman detail dan saat konfirmasi)
async function checks(orderId, t = db) {
  const o = await t.one(
    `SELECT o.*, c.nama AS pelanggan, c.batas_kredit, c.kontak FROM orders o JOIN pelanggan c ON c.id=o.pelanggan_id WHERE o.id=$1`, [orderId]);
  const drops = await t.many('SELECT * FROM order_drop WHERE order_id=$1 ORDER BY id', [orderId]);
  const out = [];
  const missing = [];
  if (!o.lokasi_muat) missing.push('lokasi muat');
  if (!o.jenis_barang) missing.push('jenis barang');
  if (!drops.length) missing.push('minimal satu drop');
  drops.forEach((d, i) => {
    if (!d.pic_penerima) missing.push(`PIC drop ${i + 1}`);
    if (!d.koli || !d.berat_kg) missing.push(`koli/berat drop ${i + 1}`);
  });
  out.push({ key: 'lengkap', label: 'Kolom wajib terisi', ok: missing.length === 0, detail: missing.length ? 'Kurang: ' + missing.join(', ') : 'Lengkap' });

  const noCoord = drops.filter((d) => d.lat === null || d.lng === null).length;
  out.push({ key: 'peta', label: 'Alamat ditemukan di peta', ok: noCoord === 0, detail: noCoord ? `${noCoord} drop belum punya koordinat` : 'Semua drop punya koordinat' });

  const outZone = drops.filter((d) => !d.drop_point_id).length;
  out.push({ key: 'zona', label: 'Drop masuk zona tarif', ok: outZone === 0, warn: true, detail: outZone ? `${outZone} drop di luar zona; tarif drop di luar rute berlaku` : 'Semua drop punya tarif zona' });

  const overdue = await t.one(
    `SELECT COUNT(*)::int n, COALESCE(SUM(total),0) s FROM invoice WHERE pelanggan_id=$1 AND status<>'lunas' AND jatuh_tempo < CURRENT_DATE`, [o.pelanggan_id]);
  out.push({ key: 'tunggakan', label: 'Tidak ada tunggakan', ok: overdue.n === 0, detail: overdue.n ? `${overdue.n} invoice lewat jatuh tempo (${f.rupiah(overdue.s)})` : 'Tidak ada invoice lewat jatuh tempo' });

  if (o.batas_kredit) {
    const open = await t.one(`SELECT COALESCE(SUM(total),0) s FROM invoice WHERE pelanggan_id=$1 AND status<>'lunas'`, [o.pelanggan_id]);
    const est = drops.reduce((s, d) => s + Number(d.tarif_drop || 0), 0);
    const ok = open.s + est <= o.batas_kredit;
    out.push({ key: 'kredit', label: 'Dalam batas kredit', ok, detail: `Piutang ${f.rupiah(open.s)} + order ${f.rupiah(est)} dari batas ${f.rupiah(o.batas_kredit)}` });
  }
  const blocking = out.filter((c) => !c.ok && !c.warn);
  return { order: o, drops, checks: out, ok: blocking.length === 0 };
}

// Lengkapi zona & tarif drop dari koordinat
async function resolveDrop(t, order, drop) {
  const zone = await tarif.findZone(order.pool_id, order.pelanggan_id, drop.lat, drop.lng, order.jenis_kendaraan, t);
  let tarifJual = 0;
  if (zone) {
    const td = await tarif.tarifDrop(zone.id, f.isoDate(order.jadwal_muat), t);
    tarifJual = td ? td.tarif_jual : 0;
  }
  return { drop_point_id: zone ? zone.id : null, tarif_drop: tarifJual, zona: zone ? zone.nama_zona : null };
}

module.exports = { checks, resolveDrop };
