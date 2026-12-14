// Order otomatis dari kontrak dedicated
const db = require('../db');
const tarif = require('./tarif');
const orderSvc = require('./order');
const f = require('../lib/format');

// Buat order dedicated untuk tanggal tertentu dari semua kontrak aktif yang punya jadwal di hari itu.
// Aman dipanggil berulang: kontrak yang sudah punya order di tanggal itu dilewati.
async function generateForDate(tanggal, kontrakId = null) {
  const d = f.toDate(tanggal);
  const hari = d.getDay() === 0 ? 7 : d.getDay();
  const list = await db.many(
    `SELECT k.*, j.jam_muat, j.jumlah_rit, p.kode AS pool_kode, r.jenis_kendaraan, c.nama AS pelanggan, c.alamat AS alamat_pelanggan
       FROM kontrak_dedicated k JOIN jadwal_kontrak j ON j.kontrak_id=k.id JOIN pool p ON p.id=k.pool_id
       JOIN rute r ON r.id=k.rute_id JOIN pelanggan c ON c.id=k.pelanggan_id
      WHERE k.status='aktif' AND j.hari=$1 AND $2::date BETWEEN k.periode_mulai AND k.periode_akhir
        AND ($3::bigint IS NULL OR k.id=$3)`,
    [hari, tanggal, kontrakId]);
  const created = [];
  for (const k of list) {
    const exists = await db.one(`SELECT id FROM orders WHERE kontrak_id=$1 AND jadwal_muat::date=$2 LIMIT 1`, [k.id, tanggal]);
    if (exists) continue;
    const o = await db.tx(async (t) => {
      const ymd = tanggal.slice(2).replace(/-/g, '');
      const no = await db.nextNumber(t, 'orders', 'no_order', `ORD-${k.pool_kode}-${ymd}-`);
      const order = await t.one(
        `INSERT INTO orders (no_order, pool_id, pelanggan_id, kontrak_id, tipe, jadwal_muat, lokasi_muat, jenis_barang, jenis_kendaraan, status, catatan)
         VALUES ($1,$2,$3,$4,'dedicated',($5::date + $6::time),$7,'Sesuai kontrak',$8,'dikonfirmasi',$9) RETURNING *`,
        [no, k.pool_id, k.pelanggan_id, k.id, tanggal, k.jam_muat, 'Gudang ' + k.pelanggan, k.jenis_kendaraan, 'Dibuat otomatis dari ' + k.nomor]);
      // drop point standar kontrak; kontrak lama tanpa daftar drop memakai zona rute
      const kds = await t.many('SELECT * FROM kontrak_drop WHERE kontrak_id=$1 ORDER BY urutan', [k.id]);
      if (kds.length) {
        for (const d of kds) {
          const z = await orderSvc.resolveDrop(t, order, d);
          await t.query(
            `INSERT INTO order_drop (order_id, drop_point_id, nama_penerima, alamat, lat, lng, pic_penerima, jendela_mulai, jendela_selesai, koli, berat_kg, tarif_drop)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [order.id, z.drop_point_id, d.nama_penerima, d.alamat, d.lat, d.lng, d.pic_penerima, d.jendela_mulai, d.jendela_selesai, d.koli, d.berat_kg, k.tarif_drop]);
        }
      } else {
        const dps = await t.many('SELECT * FROM drop_point WHERE rute_id=$1 ORDER BY urutan_standar LIMIT $2', [k.rute_id, Math.max(k.min_drop_per_rit, 1)]);
        for (const dp of dps) {
          await t.query(
            `INSERT INTO order_drop (order_id, drop_point_id, nama_penerima, alamat, lat, lng, pic_penerima, jendela_mulai, jendela_selesai, koli, berat_kg, tarif_drop)
             VALUES ($1,$2,$3,$4,$5,$6,'Sesuai kontrak','07:00','11:00',20,300,$7)`,
            [order.id, dp.id, 'Drop standar ' + dp.nama_zona, dp.nama_zona, dp.lat, dp.lng, k.tarif_drop]);
        }
      }
      return order;
    });
    created.push(o);
  }
  return created;
}

module.exports = { generateForDate };
