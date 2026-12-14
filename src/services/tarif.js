// Tarif rute & drop point
const db = require('../db');

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Versi tarif yang berlaku pada tanggal tertentu
async function activeVersion(ruteId, tanggal, t = db) {
  return t.one(
    `SELECT * FROM tarif_versi WHERE rute_id=$1 AND status='aktif' AND berlaku_dari <= $2
       AND (berlaku_sampai IS NULL OR berlaku_sampai >= $2) ORDER BY versi DESC LIMIT 1`,
    [ruteId, tanggal]
  );
}

// Cari zona drop point terdekat yang radiusnya mencakup koordinat, di rute aktif milik pool
async function findZone(poolId, pelangganId, lat, lng, jenisKendaraan, t = db) {
  if (lat === null || lng === null || lat === undefined) return null;
  const rows = await t.many(
    `SELECT dp.*, r.kode AS rute_kode, r.pelanggan_id, r.jenis_kendaraan
       FROM drop_point dp JOIN rute r ON r.id = dp.rute_id
      WHERE r.pool_id=$1 AND r.status='aktif' AND (r.pelanggan_id IS NULL OR r.pelanggan_id=$2)
        AND ($3::text IS NULL OR r.jenis_kendaraan=$3)`,
    [poolId, pelangganId, jenisKendaraan || null]
  );
  let best = null;
  for (const dp of rows) {
    const d = haversineKm(Number(lat), Number(lng), Number(dp.lat), Number(dp.lng));
    if (d <= Number(dp.radius_km)) {
      // rute khusus pelanggan didahulukan, lalu yang terdekat
      const score = (dp.pelanggan_id ? 0 : 1000) + d;
      if (!best || score < best.score) best = { ...dp, jarak: d, score };
    }
  }
  return best;
}

async function tarifDrop(dropPointId, tanggal, t = db) {
  return t.one(
    `SELECT td.tarif_jual, td.tarif_biaya, tv.versi FROM tarif_drop td
       JOIN tarif_versi tv ON tv.id = td.tarif_versi_id
       JOIN drop_point dp ON dp.id = td.drop_point_id
      WHERE td.drop_point_id=$1 AND tv.rute_id = dp.rute_id AND tv.status='aktif' AND tv.berlaku_dari <= $2
        AND (tv.berlaku_sampai IS NULL OR tv.berlaku_sampai >= $2)
      ORDER BY tv.versi DESC LIMIT 1`,
    [dropPointId, tanggal]
  );
}

module.exports = { haversineKm, activeVersion, findZone, tarifDrop };
