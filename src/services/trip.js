// Logika trip: perencanaan, alokasi, dispatch, monitoring, tutup trip
const db = require('../db');
const tarif = require('./tarif');
const wa = require('../lib/whatsapp');
const f = require('../lib/format');
const { fail } = require('../lib/http');

const P2H_ITEMS = [
  ['Rem kaki berfungsi', true], ['Rem tangan berfungsi', true], ['Tekanan angin semua ban', true],
  ['Lampu utama, rem, dan sein', true], ['Klakson dan alarm mundur', false], ['Level oli mesin', false],
  ['Air radiator', false], ['Air wiper', false], ['Ban cadangan, dongkrak, segitiga', false], ['STNK & KIR di kendaraan', true]
];

// Tarif uang jalan standar
const UJ = { bbmPerKm: Number(process.env.UJ_BBM_PER_KM || 1450), tol: Number(process.env.UJ_TOL || 96000), parkirPerDrop: Number(process.env.UJ_PARKIR_PER_DROP || 5000), makan: Number(process.env.UJ_MAKAN || 60000) };

async function getTrip(id, t = db) {
  const trip = await t.one(
    `SELECT t.*, r.kode AS rute_kode, r.nama AS rute_nama, r.jenis_kendaraan, p.kode AS pool_kode, p.nama AS pool_nama,
            u.no_polisi, u.jenis AS unit_jenis, u.kapasitas_kg, u.kapasitas_m3, u.odometer AS unit_odometer,
            d.nama AS pengemudi, d.no_whatsapp
       FROM trip t JOIN rute r ON r.id=t.rute_id JOIN pool p ON p.id=t.pool_id
       LEFT JOIN unit u ON u.id=t.unit_id LEFT JOIN pengemudi d ON d.id=t.pengemudi_id
      WHERE t.id=$1`, [id]);
  if (!trip) throw fail(404, 'Trip tidak ditemukan.');
  const stops = await t.many(
    `SELECT ts.*, od.nama_penerima, od.alamat, od.pic_penerima, od.jendela_mulai, od.jendela_selesai, od.koli, od.berat_kg,
            od.volume_m3, od.tarif_drop, od.order_id, o.no_order, o.no_po, c.nama AS pelanggan, dp.nama_zona,
            sa.id AS sa_id, sa.no_sa, sa.status AS sa_status, sa.koli_terima, sa.penerima, sa.waktu_ttd
       FROM trip_stop ts JOIN order_drop od ON od.id=ts.order_drop_id JOIN orders o ON o.id=od.order_id
       JOIN pelanggan c ON c.id=o.pelanggan_id LEFT JOIN drop_point dp ON dp.id=od.drop_point_id
       LEFT JOIN surat_angkut sa ON sa.trip_stop_id=ts.id
      WHERE ts.trip_id=$1 ORDER BY ts.urutan`, [id]);
  trip.stops = stops;
  trip.totalBerat = stops.reduce((s, x) => s + Number(x.berat_kg), 0);
  trip.totalVolume = stops.reduce((s, x) => s + Number(x.volume_m3 || 0), 0);
  trip.totalKoli = stops.reduce((s, x) => s + x.koli, 0);
  return trip;
}

// Hitung ulang km, pendapatan, biaya dari stop
async function recompute(t, tripId) {
  const trip = await t.one('SELECT * FROM trip WHERE id=$1', [tripId]);
  const v = await tarif.activeVersion(trip.rute_id, trip.tanggal, t);
  const rows = await t.many(
    `SELECT od.tarif_drop, od.drop_point_id, dp.jarak_dari_pool_km, od.lat, od.lng
       FROM trip_stop ts JOIN order_drop od ON od.id=ts.order_drop_id LEFT JOIN drop_point dp ON dp.id=od.drop_point_id
      WHERE ts.trip_id=$1`, [tripId]);
  let biayaDrop = 0;
  for (const r of rows) {
    if (r.drop_point_id) {
      const td = await tarif.tarifDrop(r.drop_point_id, trip.tanggal, t);
      biayaDrop += td ? Number(td.tarif_biaya) : 0;
    }
  }
  const pend = (v ? Number(v.tarif_jual_rute) : 0) + rows.reduce((s, r) => s + Number(r.tarif_drop), 0);
  const biaya = (v ? Number(v.tarif_biaya_rute) : 0) + biayaDrop;
  const km = rows.length ? Math.max(...rows.map((r) => Number(r.jarak_dari_pool_km || 15))) * 2 : 0;
  await t.query('UPDATE trip SET pendapatan_est=$2, biaya_est=$3, km_rencana=$4 WHERE id=$1', [tripId, pend, biaya, km]);
}

async function createTrip(t, { poolId, ruteId, tanggal, dropIds }) {
  if (!dropIds.length) throw fail(400, 'Pilih minimal satu drop.');
  const drops = await t.many(
    `SELECT od.*, o.pool_id, o.status AS order_status, dp.urutan_standar, dp.rute_id
       FROM order_drop od JOIN orders o ON o.id=od.order_id LEFT JOIN drop_point dp ON dp.id=od.drop_point_id
      WHERE od.id = ANY($1) AND NOT EXISTS (SELECT 1 FROM trip_stop ts JOIN trip tr ON tr.id=ts.trip_id WHERE ts.order_drop_id=od.id AND tr.status<>'batal')`,
    [dropIds]);
  if (drops.length !== dropIds.length) throw fail(400, 'Sebagian drop sudah masuk trip lain atau tidak ditemukan.');
  if (drops.some((d) => Number(d.pool_id) !== Number(poolId))) throw fail(400, 'Semua drop harus dari pool yang sama.');
  if (drops.some((d) => !['dikonfirmasi', 'masuk_trip'].includes(d.order_status))) throw fail(400, 'Hanya order yang sudah dikonfirmasi yang bisa direncanakan.');
  const pool = await t.one('SELECT kode FROM pool WHERE id=$1', [poolId]);
  const ymd = tanggal.slice(2).replace(/-/g, '');
  const no = await db.nextNumber(t, 'trip', 'no_trip', `TRP-${pool.kode}-${ymd}-`, 2);
  const trip = await t.one(`INSERT INTO trip (no_trip, pool_id, rute_id, tanggal) VALUES ($1,$2,$3,$4) RETURNING *`, [no, poolId, ruteId, tanggal]);
  // urutkan sesuai urutan standar zona, sisanya di belakang
  drops.sort((a, b) => (a.urutan_standar || 99) - (b.urutan_standar || 99));
  for (const [i, d] of drops.entries()) {
    await t.query('INSERT INTO trip_stop (trip_id, order_drop_id, urutan) VALUES ($1,$2,$3)', [trip.id, d.id, i + 1]);
  }
  await t.query("UPDATE orders SET status='masuk_trip' WHERE id = ANY($1)", [[...new Set(drops.map((d) => d.order_id))]]);
  await recompute(t, trip.id);
  return trip;
}

async function cancelTrip(t, tripId) {
  const trip = await t.one('SELECT * FROM trip WHERE id=$1', [tripId]);
  if (!['direncanakan', 'teralokasi'].includes(trip.status)) throw fail(400, 'Trip yang sudah berangkat tidak bisa dibatalkan.');
  const orderIds = (await t.many('SELECT DISTINCT od.order_id FROM trip_stop ts JOIN order_drop od ON od.id=ts.order_drop_id WHERE ts.trip_id=$1', [tripId])).map((r) => r.order_id);
  await t.query('DELETE FROM trip_stop WHERE trip_id=$1', [tripId]);
  await t.query("UPDATE trip SET status='batal' WHERE id=$1", [tripId]);
  if (trip.unit_id) await t.query("UPDATE unit SET status='siap' WHERE id=$1 AND status='jalan'", [trip.unit_id]);
  await t.query(`UPDATE orders o SET status='dikonfirmasi' WHERE o.id = ANY($1) AND NOT EXISTS (
     SELECT 1 FROM order_drop od JOIN trip_stop ts ON ts.order_drop_id=od.id WHERE od.order_id=o.id)`, [orderIds]);
  if (trip.pengemudi_id && trip.status === 'teralokasi') {
    const d = await t.one('SELECT * FROM pengemudi WHERE id=$1', [trip.pengemudi_id]);
    await sendWa(t, trip, d, 'batal', `Trip ${trip.no_trip} tanggal ${f.tanggal(trip.tanggal)} DIBATALKAN. Abaikan penugasan sebelumnya.`);
  }
}

// ---------- alokasi ----------
async function eligibleUnits(trip) {
  return db.many(
    `SELECT u.*,
       (SELECT MIN(berlaku_sampai) FROM dokumen_unit du WHERE du.unit_id=u.id) AS dok_min,
       EXISTS (SELECT 1 FROM trip x WHERE x.unit_id=u.id AND x.tanggal=$2 AND x.status IN ('teralokasi','berangkat') AND x.id<>$3) AS bentrok
       FROM unit u WHERE u.pool_id=$1 ORDER BY u.status='siap' DESC, u.jenis, u.no_polisi`,
    [trip.pool_id, trip.tanggal, trip.id]);
}
async function eligibleDrivers(trip) {
  return db.many(
    `SELECT d.*, EXISTS (SELECT 1 FROM trip x WHERE x.pengemudi_id=d.id AND x.tanggal=$2 AND x.status IN ('teralokasi','berangkat') AND x.id<>$3) AS bentrok
       FROM pengemudi d WHERE d.pool_id=$1 AND d.status='aktif' ORDER BY d.nama`,
    [trip.pool_id, trip.tanggal, trip.id]);
}

function unitProblem(u, trip) {
  if (u.status !== 'siap') return 'Status unit ' + f.statusLabel(u.status);
  if (u.dok_min && u.dok_min < trip.tanggal) return 'Dokumen kendaraan kedaluwarsa';
  if (u.bentrok) return 'Sudah dipakai trip lain di tanggal ini';
  if (Number(u.kapasitas_kg) < trip.totalBerat) return `Kapasitas ${f.angka(u.kapasitas_kg)} kg kurang dari muatan ${f.angka(trip.totalBerat)} kg`;
  return null;
}
function driverProblem(d, trip) {
  if (d.sim_berlaku < trip.tanggal) return 'SIM kedaluwarsa';
  if (d.bentrok) return 'Sudah bertugas di trip lain tanggal ini';
  return null;
}

async function sendWa(t, trip, driver, jenis, isi) {
  const n = await t.one(
    `INSERT INTO notifikasi_wa (trip_id, pengemudi_id, jenis, tujuan, isi) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [trip.id, driver.id, jenis, driver.no_whatsapp, isi]);
  try {
    const r = await wa.send(driver.no_whatsapp, isi);
    await t.query("UPDATE notifikasi_wa SET status='terkirim', waktu_kirim=now(), pesan_id=$2 WHERE id=$1", [n.id, r.id]);
  } catch (e) {
    await t.query("UPDATE notifikasi_wa SET status='gagal', balasan=$2 WHERE id=$1", [n.id, e.message.slice(0, 255)]);
  }
}

function waMessage(trip) {
  const lines = trip.stops.map((s, i) => `${i + 1}. ${s.nama_penerima} (${s.nama_zona || 'di luar zona'}) · ${f.jam(s.jendela_mulai)}–${f.jam(s.jendela_selesai)} · ${s.koli} koli`);
  return [
    `PENUGASAN ${trip.no_trip}`,
    `Tanggal: ${f.tanggal(trip.tanggal)} · Pool ${trip.pool_kode}`,
    `Unit: ${trip.no_polisi} (${trip.unit_jenis})`,
    `Rute: ${trip.rute_nama}`,
    `Drop:`, ...lines,
    `Lakukan P2H sebelum berangkat. Balas SIAP untuk konfirmasi.`,
    `Saat sampai di lokasi drop, balas TIBA (drop berikutnya) atau TIBA 2 (nomor drop), atau kirim Lokasi Anda.`,
    `Setelah bongkar, kirim FOTO SA bertanda tangan dengan keterangan POD. Balas FORMAT untuk contoh.`
  ].join('\n');
}

async function allocate(t, tripId, unitId, driverId) {
  const trip = await getTrip(tripId, t);
  if (!['direncanakan', 'teralokasi'].includes(trip.status)) throw fail(400, 'Trip ini sudah berangkat.');
  const unit = (await eligibleUnits(trip)).find((u) => Number(u.id) === Number(unitId));
  const drv = (await eligibleDrivers(trip)).find((d) => Number(d.id) === Number(driverId));
  if (!unit || !drv) throw fail(400, 'Unit atau pengemudi tidak ditemukan di pool ini.');
  const pu = unitProblem(unit, trip), pd = driverProblem(drv, trip);
  if (pu) throw fail(400, 'Unit tidak bisa dipilih: ' + pu);
  if (pd) throw fail(400, 'Pengemudi tidak bisa dipilih: ' + pd);
  const revisi = trip.status === 'teralokasi';
  const oldDriver = trip.pengemudi_id;
  await t.query("UPDATE trip SET unit_id=$2, pengemudi_id=$3, status='teralokasi' WHERE id=$1", [tripId, unitId, driverId]);
  const fresh = await getTrip(tripId, t);
  if (revisi && oldDriver && Number(oldDriver) !== Number(driverId)) {
    const od = await t.one('SELECT * FROM pengemudi WHERE id=$1', [oldDriver]);
    await sendWa(t, fresh, od, 'batal', `Penugasan ${fresh.no_trip} dialihkan ke pengemudi lain. Abaikan pesan sebelumnya.`);
  }
  await sendWa(t, fresh, drv, revisi ? 'revisi' : 'penugasan', (revisi ? '[REVISI] ' : '') + waMessage(fresh));
  return fresh;
}

// ---------- dispatch ----------
async function issueDocs(t, tripId) {
  const trip = await getTrip(tripId, t);
  const ymd = String(trip.tanggal).slice(2).replace(/-/g, '');
  const orderIds = [...new Set(trip.stops.map((s) => s.order_id))];
  for (const oid of orderIds) {
    let spk = await t.one('SELECT * FROM spk WHERE trip_id=$1 AND order_id=$2', [tripId, oid]);
    if (!spk) {
      const no = await db.nextNumber(t, 'spk', 'no_spk', `SPK-${trip.pool_kode}-${ymd}-`, 4);
      spk = await t.one('INSERT INTO spk (no_spk, trip_id, order_id) VALUES ($1,$2,$3) RETURNING *', [no, tripId, oid]);
    }
    for (const s of trip.stops.filter((x) => x.order_id === oid && !x.sa_id)) {
      const no = await db.nextNumber(t, 'surat_angkut', 'no_sa', `SA-${trip.pool_kode}-${ymd}-`, 4);
      await t.query('INSERT INTO surat_angkut (no_sa, spk_id, trip_stop_id, koli_kirim) VALUES ($1,$2,$3,$4)', [no, spk.id, s.id, s.koli]);
    }
  }
}

async function recordP2H(t, tripId, { odometer, hasil }) {
  const trip = await getTrip(tripId, t);
  if (trip.status !== 'teralokasi') throw fail(400, 'P2H hanya untuk trip yang sudah teralokasi dan belum berangkat.');
  const temuanKritis = P2H_ITEMS.filter(([item, kritis], i) => kritis && hasil[i] === 'temuan');
  const status = temuanKritis.length ? 'tidak_layak' : 'layak';
  if (odometer < trip.unit_odometer) throw fail(400, `Odometer tidak boleh lebih kecil dari catatan terakhir (${f.angka(trip.unit_odometer)} km).`);
  const p = await t.one(
    'INSERT INTO p2h (trip_id, unit_id, pengemudi_id, odometer, hasil) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [tripId, trip.unit_id, trip.pengemudi_id, odometer, status]);
  for (const [i, [item, kritis]] of P2H_ITEMS.entries()) {
    await t.query('INSERT INTO p2h_item (p2h_id, item, kritis, hasil) VALUES ($1,$2,$3,$4)', [p.id, item, kritis, hasil[i] === 'temuan' ? 'temuan' : 'baik']);
  }
  await t.query('UPDATE unit SET odometer=$2 WHERE id=$1', [trip.unit_id, odometer]);
  if (status === 'tidak_layak') {
    const no = await db.nextNumber(t, 'work_order', 'no_wo', `WO-${trip.pool_kode}-${String(trip.tanggal).slice(2, 7).replace('-', '')}-`, 3);
    await t.query(`INSERT INTO work_order (no_wo, unit_id, p2h_id, jenis_servis, jadwal, status) VALUES ($1,$2,$3,$4,CURRENT_DATE,'dijadwalkan')`,
      [no, trip.unit_id, p.id, 'Perbaikan temuan P2H: ' + temuanKritis.map((x) => x[0]).join(', ')]);
    await t.query("UPDATE unit SET status='servis' WHERE id=$1", [trip.unit_id]);
  }
  return { p2h: p, status };
}

async function prepareUangJalan(t, tripId) {
  const trip = await getTrip(tripId, t);
  let uj = await t.one('SELECT * FROM uang_jalan WHERE trip_id=$1', [tripId]);
  if (uj) return uj;
  const items = [
    ['BBM', 'per_km', Math.round((trip.km_rencana * UJ.bbmPerKm) / 1000) * 1000],
    ['Tol', 'tetap', trip.km_rencana > 20 ? UJ.tol : 0],
    ['Parkir', 'per_drop', trip.stops.length * UJ.parkirPerDrop],
    ['Makan', 'borongan', UJ.makan]
  ];
  uj = await t.one('INSERT INTO uang_jalan (trip_id, pengemudi_id, total_cair) VALUES ($1,$2,$3) RETURNING *',
    [tripId, trip.pengemudi_id, items.reduce((s, x) => s + x[2], 0)]);
  for (const [pos, dasar, n] of items) {
    await t.query('INSERT INTO uang_jalan_item (uang_jalan_id, pos, dasar, nominal_standar) VALUES ($1,$2,$3,$4)', [uj.id, pos, dasar, n]);
  }
  return uj;
}

async function dispatchReadiness(tripId, t = db) {
  const trip = await getTrip(tripId, t);
  const p2h = await t.one('SELECT * FROM p2h WHERE trip_id=$1 ORDER BY id DESC LIMIT 1', [tripId]);
  const uj = await t.one('SELECT * FROM uang_jalan WHERE trip_id=$1', [tripId]);
  const saCount = trip.stops.filter((s) => s.sa_id).length;
  const wa = await t.one("SELECT * FROM notifikasi_wa WHERE trip_id=$1 AND jenis IN ('penugasan','revisi') ORDER BY id DESC LIMIT 1", [tripId]);
  const checks = [
    { label: 'Penugasan WhatsApp', ok: !!wa && ['terkirim', 'dibaca', 'dikonfirmasi'].includes(wa.status), detail: wa ? f.statusLabel(wa.status) : 'Belum dikirim' },
    { label: 'P2H layak jalan', ok: !!p2h && p2h.hasil === 'layak', detail: p2h ? f.statusLabel(p2h.hasil) : 'Belum diisi' },
    { label: 'SPK & SA terbit', ok: trip.stops.length > 0 && saCount === trip.stops.length, detail: `${saCount}/${trip.stops.length} SA` },
    { label: 'Uang jalan cair', ok: !!uj && uj.status === 'cair', detail: uj ? f.statusLabel(uj.status) : 'Belum dibuat' }
  ];
  return { trip, p2h, uj, wa, checks, ready: checks.every((c) => c.ok) };
}

async function gateOut(t, tripId) {
  const r = await dispatchReadiness(tripId, t);
  if (r.trip.status !== 'teralokasi') throw fail(400, 'Trip tidak dalam status teralokasi.');
  if (!r.ready) throw fail(400, 'Belum bisa gate out: ' + r.checks.filter((c) => !c.ok).map((c) => c.label).join(', '));
  await t.query("UPDATE trip SET status='berangkat', berangkat_at=now(), odometer_awal=$2 WHERE id=$1", [tripId, r.p2h.odometer]);
  await t.query("UPDATE unit SET status='jalan' WHERE id=$1", [r.trip.unit_id]);
  const first = r.trip.stops[0];
  if (first) await t.query("UPDATE trip_stop SET status='berikutnya' WHERE id=$1", [first.id]);
}

// ---------- monitoring & POD ----------
async function recordPod(t, stopId, { koliTerima, penerima, catatan, jenisCatatan, ditolak }) {
  const s = await t.one(
    `SELECT ts.*, t.status AS trip_status, t.id AS trip_id, sa.id AS sa_id, sa.koli_kirim
       FROM trip_stop ts JOIN trip t ON t.id=ts.trip_id LEFT JOIN surat_angkut sa ON sa.trip_stop_id=ts.id WHERE ts.id=$1`, [stopId]);
  if (!s) throw fail(404, 'Drop tidak ditemukan.');
  if (!['berangkat', 'kembali'].includes(s.trip_status)) throw fail(400, 'POD hanya bisa diisi untuk trip yang sedang jalan atau baru kembali.');
  if (!s.sa_id) throw fail(400, 'SA untuk drop ini belum terbit.');
  if (!penerima) throw fail(400, 'Nama penerima wajib diisi.');
  const selisih = koliTerima !== s.koli_kirim;
  const status = ditolak ? 'ditolak' : (selisih || catatan) ? 'dengan_catatan' : 'diterima';
  await t.query(
    `UPDATE surat_angkut SET koli_terima=$2, penerima=$3, status=$4, waktu_ttd=now() WHERE id=$1`,
    [s.sa_id, ditolak ? 0 : koliTerima, penerima, status]);
  if (selisih || catatan || ditolak) {
    await t.query('INSERT INTO berita_acara (sa_id, jenis, keterangan) VALUES ($1,$2,$3)',
      [s.sa_id, ditolak ? 'tolak' : jenisCatatan || 'kurang', catatan || `Koli kirim ${s.koli_kirim}, diterima ${koliTerima}`]);
  }
  await t.query(`UPDATE trip_stop SET status=$2, tiba=COALESCE(tiba, now()), tiba_via=COALESCE(tiba_via, 'pod'), selesai=now() WHERE id=$1`,
    [stopId, ditolak ? 'gagal' : status === 'diterima' ? 'terkirim' : 'dengan_catatan']);
  const next = await t.one("SELECT id FROM trip_stop WHERE trip_id=$1 AND status='menunggu' ORDER BY urutan LIMIT 1", [s.trip_id]);
  if (next) await t.query("UPDATE trip_stop SET status='berikutnya' WHERE id=$1", [next.id]);
}

async function markArrived(t, stopId, via = 'manual', lokasi = null) {
  await t.query(`UPDATE trip_stop SET tiba=COALESCE(tiba, now()), tiba_via=COALESCE(tiba_via, $2), tiba_lat=COALESCE(tiba_lat, $3), tiba_lng=COALESCE(tiba_lng, $4) WHERE id=$1`,
    [stopId, via, lokasi ? lokasi.lat : null, lokasi ? lokasi.lng : null]);
}

async function returnToPool(t, tripId, odometerAkhir) {
  const trip = await getTrip(tripId, t);
  if (trip.status !== 'berangkat') throw fail(400, 'Trip tidak sedang jalan.');
  const open = trip.stops.filter((s) => ['menunggu', 'berikutnya'].includes(s.status));
  if (open.length) throw fail(400, `${open.length} drop belum ada POD. Isi POD atau tandai gagal lebih dulu.`);
  if (!odometerAkhir || odometerAkhir < (trip.odometer_awal || 0)) throw fail(400, `Odometer akhir harus ≥ odometer berangkat (${f.angka(trip.odometer_awal)} km).`);
  if (odometerAkhir - (trip.odometer_awal || odometerAkhir) > 3000) throw fail(400, 'Jarak tempuh lebih dari 3.000 km untuk satu trip; periksa lagi angka odometer.');
  await t.query("UPDATE trip SET status='kembali', kembali_at=now(), odometer_akhir=$2, km_aktual=$3 WHERE id=$1",
    [tripId, odometerAkhir, odometerAkhir - (trip.odometer_awal || odometerAkhir)]);
}

// ---------- tutup trip ----------
// Selesaikan selisih uang jalan: sisa dikembalikan pengemudi, kekurangan diganti perusahaan
async function settleSelisih(t, tripId, { metode, catatan, userId }) {
  const uj = await t.one('SELECT * FROM uang_jalan WHERE trip_id=$1 FOR UPDATE', [tripId]);
  if (!uj || uj.status !== 'dipertanggungjawabkan') throw fail(400, 'Isi pertanggungjawaban uang jalan lebih dulu.');
  if (uj.selisih_selesai_at) throw fail(400, 'Selisih sudah diselesaikan.');
  const sel = Number(uj.selisih);
  const arah = sel > 0 ? 'dikembalikan_pengemudi' : sel < 0 ? 'diganti_perusahaan' : 'nihil';
  if (!['tunai', 'transfer', 'potong_gaji'].includes(metode)) throw fail(400, 'Pilih metode penyelesaian.');
  if (metode === 'potong_gaji' && arah !== 'dikembalikan_pengemudi') throw fail(400, 'Potong gaji hanya untuk sisa yang harus dikembalikan pengemudi.');
  await t.query(`UPDATE uang_jalan SET selisih_arah=$2, selisih_metode=$3, selisih_catatan=$4, selisih_selesai_at=now(), selisih_selesai_oleh=$5 WHERE id=$1`,
    [uj.id, arah, metode, catatan || null, userId]);
  return { ...uj, arah };
}

async function closeTrip(t, tripId) {
  const trip = await getTrip(tripId, t);
  if (trip.status !== 'kembali') throw fail(400, 'Trip belum kembali ke pool.');
  const uj = await t.one('SELECT * FROM uang_jalan WHERE trip_id=$1', [tripId]);
  if (!uj || uj.status !== 'dipertanggungjawabkan') throw fail(400, 'Uang jalan belum dipertanggungjawabkan.');
  if (Number(uj.selisih) !== 0 && !uj.selisih_selesai_at) {
    throw fail(400, Number(uj.selisih) > 0
      ? `Pengembalian sisa uang jalan ${f.rupiah(uj.selisih)} dari pengemudi belum dicatat.`
      : `Penggantian kekurangan uang jalan ${f.rupiah(-uj.selisih)} ke pengemudi belum dicatat.`);
  }
  if (uj.selisih_metode === 'transfer') {
    const n = Number((await t.one("SELECT COUNT(*) n FROM bukti_transaksi WHERE uang_jalan_id=$1 AND jenis='selisih'", [uj.id])).n);
    if (!n) throw fail(400, 'Bukti transfer penyelesaian selisih belum diunggah.');
  }
  const noPod = trip.stops.filter((s) => s.sa_status === 'terbit');
  if (noPod.length) throw fail(400, `${noPod.length} SA belum ada POD.`);
  await t.query("UPDATE trip SET status='ditutup' WHERE id=$1", [tripId]);
  await t.query("UPDATE uang_jalan SET status='selesai' WHERE id=$1", [uj.id]);
  await t.query("UPDATE unit SET status=CASE WHEN status='jalan' THEN 'siap' ELSE status END, odometer=GREATEST(odometer,$2) WHERE id=$1", [trip.unit_id, trip.odometer_akhir || 0]);
  // order terkirim bila semua drop-nya sudah final
  const orderIds = [...new Set(trip.stops.map((s) => s.order_id))];
  await t.query(`UPDATE orders o SET status='terkirim' WHERE o.id = ANY($1) AND NOT EXISTS (
      SELECT 1 FROM order_drop od LEFT JOIN trip_stop ts ON ts.order_drop_id=od.id
       WHERE od.order_id=o.id AND (ts.id IS NULL OR ts.status IN ('menunggu','berikutnya')))`, [orderIds]);
}

module.exports = {
  P2H_ITEMS, UJ, getTrip, recompute, createTrip, cancelTrip, eligibleUnits, eligibleDrivers, unitProblem, driverProblem,
  allocate, sendWa, issueDocs, recordP2H, prepareUangJalan, dispatchReadiness, gateOut, recordPod, markArrived, returnToPool, closeTrip, settleSelisih
};
