// Data contoh untuk mencoba aplikasi. Semua tanggal relatif terhadap hari ini.
require('dotenv').config();
process.env.TZ = process.env.TZ || 'Asia/Jakarta';
const { pool } = require('../src/db');
const { hashPassword, sha256 } = require('../src/lib/security');
const { MODULES } = require('../src/lib/modules');

let client;
const q = (t, p) => client.query(t, p);
async function ins(table, obj) {
  const keys = Object.keys(obj);
  const r = await q(
    `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
    keys.map((k) => obj[k])
  );
  return r.rows[0];
}

// tanggal relatif
const day = (offset, h = 0, m = 0) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
};
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const yymmdd = (d) => ymd(d).slice(2).replace(/-/g, '');
const time = (h, m = 0) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

// pseudo-random yang stabil
let seed = 42;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

const ROLE_GRANTS = {
  SUPER_ADMIN: { '*': 'LBUHSE' },
  ADMIN_PUSAT: { 'DASHBOARD MONITORING KPI': 'LE', 'ORDER PLANNING ALOKASI DISPATCH TUTUP_TRIP SERVIS REKONSILIASI': 'L', 'TARIF KONTRAK PELANGGAN UNIT PENGEMUDI BRANCH POOL': 'LBUHSE', 'PENGGUNA': 'LBU', 'AUDIT': 'L' },
  MANAJEMEN: { '*': 'LE', 'PENGGUNA PERAN AUDIT': '' },
  KEPALA_BRANCH: { 'DASHBOARD': 'LE', 'ORDER PLANNING ALOKASI MONITORING KPI': 'LBUE', 'DISPATCH TUTUP_TRIP SERVIS': 'LBUSE', 'REKONSILIASI TARIF KONTRAK PELANGGAN': 'LE', 'UNIT PENGEMUDI': 'LBUE', 'POOL': 'LUE', 'PENGGUNA': 'L' },
  KEPALA_POOL: { 'DASHBOARD': 'LE', 'ORDER PLANNING ALOKASI MONITORING KPI': 'LBUE', 'DISPATCH TUTUP_TRIP SERVIS': 'LBUSE', 'TARIF KONTRAK PELANGGAN': 'L', 'UNIT PENGEMUDI': 'LBU' },
  DISPATCHER: { 'DASHBOARD': 'L', 'ORDER': 'LU', 'PLANNING ALOKASI MONITORING DISPATCH TUTUP_TRIP': 'LBU', 'SERVIS TARIF KONTRAK PELANGGAN UNIT PENGEMUDI': 'L' },
  ADMIN_ORDER: { 'DASHBOARD': 'L', 'ORDER': 'LBUHE', 'PLANNING MONITORING TARIF KONTRAK': 'L', 'PELANGGAN': 'LBU' },
  FINANCE: { 'DASHBOARD KPI': 'LE', 'DISPATCH TUTUP_TRIP': 'LSE', 'REKONSILIASI': 'LBUHSE', 'TARIF KONTRAK PELANGGAN': 'LE', 'ORDER': 'L' },
  FLEET_ADMIN: { 'DASHBOARD': 'L', 'SERVIS': 'LBUHSE', 'UNIT': 'LBUHE', 'PENGEMUDI': 'LBU', 'ALOKASI MONITORING': 'L', 'KPI': 'LE' }
};

async function main() {
  client = await pool.connect();
  await q('BEGIN');

  // ---------- modul & peran ----------
  const modul = {};
  for (const [i, m] of MODULES.entries()) {
    modul[m.kode] = await ins('modul', { kode: m.kode, nama: m.nama, grup: m.grup, aksi_berlaku: m.aksi, urutan: i + 1 });
  }
  const roleDefs = [
    ['SUPER_ADMIN', 'Super admin', 'Pemilik sistem; mengatur pengguna, peran, dan kebijakan keamanan.', 'semua', true],
    ['ADMIN_PUSAT', 'Admin pusat', 'Mengelola data master dan memantau semua branch.', 'semua', false],
    ['MANAJEMEN', 'Manajemen', 'Hanya melihat dan mengekspor laporan.', 'semua', false],
    ['KEPALA_BRANCH', 'Kepala branch', 'Memimpin operasional satu branch; menyetujui uang jalan, tutup trip, dan servis.', 'branch', false],
    ['KEPALA_POOL', 'Kepala pool', 'Mengawasi satu pool: dispatch, gate out, uang jalan, dan servis unit.', 'pool', false],
    ['DISPATCHER', 'Dispatcher / planner', 'Merencanakan trip, mengalokasikan unit dan pengemudi, memantau perjalanan.', 'pool', false],
    ['ADMIN_ORDER', 'Admin order', 'Menerima dan memvalidasi order pelanggan.', 'pool', false],
    ['FINANCE', 'Finance & billing', 'Pencairan dan pertanggungjawaban uang jalan, rekonsiliasi SA, dan invoice.', 'semua', false],
    ['FLEET_ADMIN', 'Fleet admin', 'Data unit, dokumen kendaraan, dan jadwal servis.', 'branch', false]
  ];
  const peran = {};
  for (const [kode, nama, deskripsi, lingkup, sistem] of roleDefs) {
    peran[kode] = await ins('peran', { kode, nama, deskripsi, lingkup_default: lingkup, sistem });
    const grants = {};
    for (const [k, v] of Object.entries(ROLE_GRANTS[kode])) {
      (k === '*' ? MODULES.map((m) => m.kode) : k.split(' ')).forEach((mk) => { grants[mk] = v; });
    }
    for (const m of MODULES) {
      const g = (grants[m.kode] || '').split('').filter((c) => m.aksi.includes(c));
      await ins('hak_akses', {
        peran_id: peran[kode].id, modul_id: modul[m.kode].id,
        lihat: g.includes('L'), buat: g.includes('B'), ubah: g.includes('U'),
        hapus: g.includes('H'), setujui: g.includes('S'), ekspor: g.includes('E')
      });
    }
  }

  // ---------- kebijakan ----------
  const kebijakan = [
    ['password_min_panjang', '10', 'Panjang minimal kata sandi'],
    ['password_kedaluwarsa_hari', '90', 'Wajib ganti kata sandi setiap n hari'],
    ['riwayat_password_jumlah', '5', 'Kata sandi lama yang tidak boleh dipakai ulang'],
    ['gagal_login_maks', '5', 'Batas salah kata sandi sebelum akun dikunci'],
    ['kunci_menit', '15', 'Lama penguncian akun'],
    ['mfa_wajib', '1', '1 = verifikasi dua langkah wajib untuk semua pengguna back office'],
    ['sesi_timeout_menit', '30', 'Keluar otomatis setelah tidak aktif'],
    ['ingat_perangkat_hari', '30', 'Lama perangkat diingat sehingga 2FA tidak diminta'],
    ['otp_berlaku_menit', '5', 'Masa berlaku kode OTP'],
    ['audit_retensi_hari', '730', 'Lama penyimpanan log audit']
  ];
  for (const [kunci, nilai, keterangan] of kebijakan) await ins('kebijakan_keamanan', { kunci, nilai, keterangan });

  // ---------- branch & pool ----------
  const branchDefs = [
    ['DKI', 'DKI Jakarta', 'Jl. Raya Bekasi Km 22, Cakung, Jakarta Timur', 'Darto Wibowo'],
    ['BTN', 'Banten', 'Jl. Gatot Subroto Km 5, Jatiuwung, Kota Tangerang', 'Rina Lestari'],
    ['JBR', 'Jawa Barat', 'Kawasan Industri Jababeka, Cikarang Utara, Kab. Bekasi', 'Hendra Saputra'],
    ['JTG', 'Jawa Tengah', 'Jl. Kaligawe Raya Km 4, Genuk, Kota Semarang', 'Siti Rahmawati'],
    ['JTM', 'Jawa Timur', 'Jl. Margomulyo No. 44, Tandes, Kota Surabaya', 'Agus Prasetyo'],
    ['BAL', 'Bali', 'Jl. By Pass Ngurah Rai No. 120, Denpasar Selatan', 'Made Suardana'],
    ['SMU', 'Sumatera Utara', 'Jl. Sisingamangaraja Km 6, Medan Amplas', 'Rudi Sinaga'],
    ['SLS', 'Sulawesi Selatan', 'Jl. Ir. Sutami No. 18, Biringkanaya, Makassar', 'Andi Rahman']
  ];
  const branch = {};
  for (const [kode, nama, alamat, pic] of branchDefs) {
    branch[kode] = await ins('branch', { kode, nama, alamat, pic, email: kode.toLowerCase() + '@contoh.co.id', telp: '021-460 1000' });
  }
  const poolDefs = [
    ['CKG', 'Pool Cakung', 'DKI', 'Jl. Raya Bekasi Km 23, Cakung, Jakarta Timur', 'Bambang Irawan'],
    ['PGD', 'Pool Pulogadung', 'DKI', 'Kawasan Industri Pulogadung, Jakarta Timur', 'Yudi Hartono'],
    ['JTW', 'Pool Jatiuwung', 'BTN', 'Jl. Gatot Subroto Km 7, Jatiuwung, Tangerang', 'Rina Lestari'],
    ['CKD', 'Pool Cikande', 'BTN', 'Modern Cikande Industrial Estate, Serang', 'Dadang Supriatna'],
    ['CKR', 'Pool Cikarang', 'JBR', 'Jl. Industri Selatan, Jababeka, Cikarang', 'Hendra Saputra'],
    ['KRW', 'Pool Karawang', 'JBR', 'KIIC, Telukjambe Barat, Karawang', 'Hendra Saputra'],
    ['GNK', 'Pool Genuk', 'JTG', 'Jl. Kaligawe Raya Km 5, Genuk, Semarang', 'Siti Rahmawati'],
    ['TDS', 'Pool Tandes', 'JTM', 'Jl. Margomulyo No. 46, Tandes, Surabaya', 'Agus Prasetyo'],
    ['SDA', 'Pool Sidoarjo', 'JTM', 'Jl. Raya Waru, Sidoarjo', 'Agus Prasetyo'],
    ['DPS', 'Pool Denpasar', 'BAL', 'Jl. By Pass Ngurah Rai No. 122, Denpasar', 'Made Suardana'],
    ['AMP', 'Pool Amplas', 'SMU', 'Jl. Sisingamangaraja Km 7, Medan', 'Rudi Sinaga'],
    ['MKS', 'Pool Makassar', 'SLS', 'Jl. Ir. Sutami No. 20, Makassar', 'Andi Rahman']
  ];
  const pl = {};
  for (const [kode, nama, b, alamat, pic] of poolDefs) {
    pl[kode] = await ins('pool', { kode, nama, branch_id: branch[b].id, alamat, pic, email: 'pool.' + kode.toLowerCase() + '@contoh.co.id', telp: '021-460 2000' });
  }

  // ---------- pelanggan ----------
  const custDefs = [
    ['SPN', 'PT Sinar Pangan Nusantara', 'Jl. Raya Bekasi Km 25, Cakung', 'Lina · 0812-1111-2222', 500000000, 30, 'mingguan'],
    ['BKM', 'CV Berkah Mart', 'Jl. Margonda Raya 210, Depok', 'Rahmat · 0813-2222-3333', 150000000, 14, 'mingguan'],
    ['KMP', 'PT Kimia Prima', 'Kawasan MM2100, Cibitung', 'Fransiska · 0811-3333-4444', 300000000, 30, 'bulanan'],
    ['STS', 'Toko Sentosa', 'Jl. Cikarang Baru 12, Cikarang', 'Hadi · 0815-4444-5555', 50000000, 14, 'mingguan'],
    ['GBT', 'Grosir Bintang', 'Jl. Juanda 88, Bekasi Timur', 'Yanto · 0816-5555-6666', 80000000, 14, 'mingguan'],
    ['APS', 'Apotek Sehat Group', 'Jl. Pemuda 15, Rawamangun', 'dr. Wulan · 0817-6666-7777', 120000000, 30, 'bulanan']
  ];
  const cust = {};
  for (const [kode, nama, alamat, kontak, batas, top, siklus] of custDefs) {
    cust[kode] = await ins('pelanggan', { kode, nama, alamat, kontak, batas_kredit: batas, top_hari: top, siklus_tagih: siklus });
  }

  // ---------- unit, dokumen, pengemudi ----------
  const unitDefs = [
    ['B 9123 KXT', 'CDD Box', 4000, 16, 48212, 'CKG'], ['B 9407 KXT', 'CDD Box', 4000, 16, 61850, 'CKG'],
    ['B 9518 KXT', 'CDD Bak', 4500, 14, 39540, 'CKG'], ['B 9622 KXT', 'Engkel Box', 2000, 9, 99150, 'CKG'],
    ['B 9734 KXT', 'Engkel Box', 2000, 9, 21300, 'CKG'], ['B 9845 KXT', 'CDD Box', 4000, 16, 79620, 'CKG'],
    ['B 9956 KXT', 'CDD Box', 4000, 16, 55400, 'CKG'], ['B 9061 KXT', 'Fuso Box', 8000, 32, 120400, 'CKG'],
    ['B 9172 KXT', 'CDD Box', 4000, 16, 9300, 'CKG'], ['B 9283 KXT', 'Engkel Box', 2000, 9, 68900, 'CKG'],
    ['B 9311 PGD', 'CDD Box', 4000, 16, 30210, 'PGD'], ['B 9422 PGD', 'Engkel Box', 2000, 9, 44120, 'PGD'],
    ['B 9533 TGR', 'CDD Box', 4000, 16, 51200, 'JTW'], ['A 8644 CKD', 'CDD Bak', 4500, 14, 33100, 'CKD'],
    ['B 9755 CKR', 'CDD Box', 4000, 16, 27800, 'CKR'], ['T 8866 KRW', 'Fuso Box', 8000, 32, 88300, 'KRW'],
    ['H 8977 GNK', 'CDD Box', 4000, 16, 64400, 'GNK'], ['L 9088 TDS', 'CDD Box', 4000, 16, 72100, 'TDS']
  ];
  const units = {};
  for (const [no, jenis, kg, m3, odo, p] of unitDefs) {
    const u = await ins('unit', { pool_id: pl[p].id, no_polisi: no, jenis, kapasitas_kg: kg, kapasitas_m3: m3, odometer: odo, interval_servis_km: 10000 });
    units[no] = u;
    for (const [jenisDok, offs] of [['STNK', 300], ['KIR', 120], ['Pajak', 200], ['Asuransi', 240]]) {
      let o = offs;
      if (no === 'B 9283 KXT' && jenisDok === 'KIR') o = -3; // KIR mati -> diblokir
      if (no === 'B 9956 KXT' && jenisDok === 'KIR') o = 12;  // segera habis
      await ins('dokumen_unit', { unit_id: u.id, jenis: jenisDok, nomor: jenisDok.slice(0, 3).toUpperCase() + '-' + u.id + '-' + (1000 + o), berlaku_sampai: ymd(day(o)) });
    }
  }
  await q("UPDATE unit SET status='diblokir' WHERE no_polisi='B 9283 KXT'");
  await q("UPDATE unit SET status='servis' WHERE no_polisi='B 9622 KXT'");

  const drvDefs = [
    ['Budi Santoso', '081288904471', 'CKG', 'B 9123 KXT'], ['Agus Gunawan', '081277701234', 'CKG', null],
    ['Dedi Kurnia', '081355502345', 'CKG', null], ['Joko Susilo', '081366603456', 'CKG', null],
    ['Rudi Hartono', '081377704567', 'CKG', null], ['Slamet Riyadi', '081388805678', 'CKG', null],
    ['Wawan Setiawan', '081399906789', 'CKG', null], ['Asep Saepudin', '081211107890', 'CKG', null],
    ['Hendra Gunawan', '081222208901', 'CKG', null], ['Tono Sugiarto', '081233309012', 'CKG', null],
    ['Iwan Kurniawan', '081244410123', 'PGD', null], ['Firman Syah', '081255521234', 'JTW', null],
    ['Ujang Sopandi', '081266632345', 'CKD', null], ['Dadan Ramdan', '081277743456', 'CKR', null]
  ];
  const drv = {};
  for (const [nama, wa, p, unitTetap] of drvDefs) {
    drv[nama] = await ins('pengemudi', {
      pool_id: pl[p].id, nama, no_whatsapp: wa, sim_golongan: 'B1 Umum',
      sim_berlaku: ymd(day(nama === 'Tono Sugiarto' ? 20 : 400)),
      unit_tetap_id: unitTetap ? units[unitTetap].id : null
    });
  }

  // ---------- rute, tarif, drop point ----------
  async function makeRoute(kode, nama, poolKode, jenis, pelangganId, jualRute, biayaRute, drops) {
    const r = await ins('rute', { pool_id: pl[poolKode].id, pelanggan_id: pelangganId, kode, nama, jenis_kendaraan: jenis, skema_tarif: 'rit_drop' });
    const v1 = await ins('tarif_versi', { rute_id: r.id, versi: 1, tarif_jual_rute: jualRute * 0.95, tarif_biaya_rute: biayaRute, berlaku_dari: ymd(day(-400)), berlaku_sampai: ymd(day(-120)), status: 'arsip' });
    const v2 = await ins('tarif_versi', { rute_id: r.id, versi: 2, tarif_jual_rute: jualRute, tarif_biaya_rute: biayaRute, berlaku_dari: ymd(day(-119)), status: 'aktif' });
    const dps = [];
    for (const [i, [zona, lat, lng, km, jual, biaya]] of drops.entries()) {
      const dp = await ins('drop_point', { rute_id: r.id, nama_zona: zona, lat, lng, radius_km: 3, urutan_standar: i + 1, jarak_dari_pool_km: km });
      await ins('tarif_drop', { tarif_versi_id: v1.id, drop_point_id: dp.id, tarif_jual: Math.round(jual * 0.95), tarif_biaya: biaya });
      await ins('tarif_drop', { tarif_versi_id: v2.id, drop_point_id: dp.id, tarif_jual: jual, tarif_biaya: biaya });
      dps.push({ ...dp, jual, biaya });
    }
    return { ...r, jualRute, biayaRute, dps };
  }
  const rBks = await makeRoute('CKG-BKS-CDD', 'Cakung → Bekasi & Cikarang', 'CKG', 'CDD Box', null, 650000, 380000, [
    ['Bekasi Barat', -6.2349, 106.9896, 14.2, 150000, 60000],
    ['Bekasi Timur', -6.2475, 107.0186, 19.8, 160000, 65000],
    ['Tambun', -6.2633, 107.0573, 26.1, 175000, 70000],
    ['Cibitung', -6.2711, 107.0897, 31.5, 190000, 75000],
    ['Cikarang', -6.2843, 107.1700, 41.0, 220000, 85000]
  ]);
  const rJkt = await makeRoute('CKG-JKT-ENG', 'Cakung → Jakarta Timur & Pusat', 'CKG', 'Engkel Box', null, 450000, 260000, [
    ['Rawamangun', -6.1957, 106.8890, 11.5, 120000, 45000],
    ['Jatinegara', -6.2152, 106.8707, 14.0, 125000, 48000],
    ['Matraman', -6.2003, 106.8581, 16.3, 130000, 50000],
    ['Senen', -6.1767, 106.8417, 19.2, 140000, 52000]
  ]);
  const rDpk = await makeRoute('CKG-DPK-CDD', 'Cakung → Depok', 'CKG', 'CDD Box', cust.BKM.id, 700000, 420000, [
    ['Cibubur', -6.3700, 106.8930, 24.0, 170000, 70000],
    ['Depok Margonda', -6.3727, 106.8340, 33.5, 190000, 78000],
    ['Cinere', -6.3311, 106.7840, 40.2, 210000, 85000]
  ]);
  const routes = [rBks, rJkt, rDpk];

  // ---------- kontrak dedicated ----------
  const ktr = await ins('kontrak_dedicated', {
    nomor: 'KTR-2026-021', pelanggan_id: cust.SPN.id, pool_id: pl.CKG.id, rute_id: rBks.id,
    unit_id: units['B 9123 KXT'].id, pengemudi_id: drv['Budi Santoso'].id,
    periode_mulai: ymd(day(-110)), periode_akhir: ymd(day(250)),
    tarif_rit: 1200000, tarif_drop: 150000, tarif_drop_tambahan: 200000, min_drop_per_rit: 4, sla_ontime: 95, status: 'aktif'
  });
  for (let h = 1; h <= 6; h++) await ins('jadwal_kontrak', { kontrak_id: ktr.id, hari: h, jam_muat: '06:00', jumlah_rit: 1 });
  const kdrop = async (kid, list) => { let u = 0; for (const [nama, alamat, lat, lng, pic, mulai, selesai, koli, berat] of list) await ins('kontrak_drop', { kontrak_id: kid, urutan: ++u, nama_penerima: nama, alamat, lat, lng, pic_penerima: pic, jendela_mulai: mulai, jendela_selesai: selesai, koli, berat_kg: berat }); };
  await kdrop(ktr.id, [
    ['Toko Sinar Bekasi Barat', 'Jl. Sultan Agung No. 21, Bekasi Barat', -6.2361, 106.9902, 'Bpk Herman · 081311220011', '07:00', '10:00', 25, 380],
    ['Agen Pangan Bekasi Timur', 'Jl. Ir. H. Juanda No. 88, Bekasi Timur', -6.2481, 107.0179, 'Ibu Wati · 081311220022', '08:00', '11:00', 20, 300],
    ['Grosir Tambun Jaya', 'Jl. Sultan Hasanudin No. 5, Tambun', -6.2640, 107.0566, 'Bpk Rudi · 081311220033', '09:00', '12:00', 30, 450],
    ['Toko Makmur Cibitung', 'Jl. Raya Cibitung No. 112, Cibitung', -6.2705, 107.0890, 'Ibu Sari · 081311220044', '10:00', '13:00', 18, 260]
  ]);
  const ktr2 = await ins('kontrak_dedicated', {
    nomor: 'KTR-2026-024', pelanggan_id: cust.KMP.id, pool_id: pl.CKG.id, rute_id: rBks.id,
    periode_mulai: ymd(day(10)), periode_akhir: ymd(day(375)),
    tarif_rit: 1350000, tarif_drop: 170000, tarif_drop_tambahan: 220000, min_drop_per_rit: 2, sla_ontime: 95, status: 'draf'
  });
  await ins('jadwal_kontrak', { kontrak_id: ktr2.id, hari: 2, jam_muat: '07:00', jumlah_rit: 1 });
  await ins('jadwal_kontrak', { kontrak_id: ktr2.id, hari: 4, jam_muat: '07:00', jumlah_rit: 1 });
  await kdrop(ktr2.id, [
    ['Minimarket KMP Bekasi Barat', 'Jl. Ahmad Yani No. 3, Bekasi Barat', -6.2340, 106.9880, 'Bpk Anton · 081322330011', '07:00', '10:00', 40, 520],
    ['Minimarket KMP Tambun', 'Jl. Raya Tambun No. 77, Tambun', -6.2628, 107.0580, 'Ibu Lina · 081322330022', '09:00', '12:00', 35, 460]
  ]);

  // ---------- pengguna ----------
  const pw = await hashPassword('Armada12345');
  const userDefs = [
    ['Darto Wibowo', 'darto.wibowo@contoh.co.id', 'SUPER_ADMIN', 'semua', null, null, '081210001000'],
    ['Rina Lestari', 'rina.lestari@contoh.co.id', 'KEPALA_BRANCH', 'branch', 'BTN', null, '081210002000'],
    ['Hendra Saputra', 'hendra.saputra@contoh.co.id', 'MANAJEMEN', 'semua', null, null, '081210003000'],
    ['Bambang Irawan', 'bambang.irawan@contoh.co.id', 'KEPALA_POOL', 'pool', null, 'CKG', '081210004000'],
    ['Sari Wulandari', 'sari.wulandari@contoh.co.id', 'DISPATCHER', 'pool', null, 'CKG', '081210005000'],
    ['Fajar Nugroho', 'fajar.nugroho@contoh.co.id', 'ADMIN_ORDER', 'pool', null, 'CKG', '081210006000'],
    ['Dewi Anggraini', 'dewi.anggraini@contoh.co.id', 'FINANCE', 'semua', null, null, '081210007000'],
    ['Yudi Hartono', 'yudi.hartono@contoh.co.id', 'FLEET_ADMIN', 'branch', 'DKI', null, '081210008000']
  ];
  const users = {};
  for (const [nama, email, role, lingkup, b, p, wa] of userDefs) {
    const u = await ins('pengguna_akses', {
      nama, email, password_hash: pw, peran_id: peran[role].id, lingkup,
      branch_id: b ? branch[b].id : null, pool_id: p ? pl[p].id : null,
      mfa_aktif: true, password_diganti: ymd(day(-20)), status: 'aktif'
    });
    await ins('mfa_faktor', { pengguna_id: u.id, jenis: 'whatsapp', tujuan: wa, utama: true });
    await ins('riwayat_password', { pengguna_id: u.id, password_hash: pw });
    users[role] = u;
  }

  // ---------- order & trip historis (30 hari) + hari ini ----------
  const pelangganBiasa = [cust.GBT, cust.STS, cust.APS, cust.BKM, cust.SPN];
  const penerima = ['Toko Makmur Jaya', 'Grosir Bintang', 'Minimarket Kencana', 'Toko Abadi', 'Apotek Sehat', 'Toko Lestari', 'Swalayan Prima', 'Toko Sumber Rejeki', 'Warung Bu Siti', 'Toko Maju'];
  const ckgUnits = ['B 9123 KXT', 'B 9407 KXT', 'B 9518 KXT', 'B 9734 KXT', 'B 9845 KXT', 'B 9956 KXT', 'B 9061 KXT', 'B 9172 KXT'];
  const ckgDrivers = ['Budi Santoso', 'Agus Gunawan', 'Dedi Kurnia', 'Joko Susilo', 'Rudi Hartono', 'Slamet Riyadi', 'Wawan Setiawan', 'Asep Saepudin'];
  let orderSeq = {}, tripSeq = {}, spkSeq = 0, saSeq = 0;
  const pad = (n, w = 3) => String(n).padStart(w, '0');

  async function createOrder(d, c, route, nDrops, status, opts = {}) {
    const key = yymmdd(d);
    orderSeq[key] = (orderSeq[key] || 0) + 1;
    const o = await ins('orders', {
      no_order: `ORD-CKG-${key}-${pad(orderSeq[key])}`, pool_id: pl.CKG.id, pelanggan_id: c.id,
      kontrak_id: opts.kontrak || null, tipe: opts.kontrak ? 'dedicated' : 'biasa', no_po: 'PO-' + c.kode + '-' + key + pad(orderSeq[key]),
      jadwal_muat: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 6, 0), lokasi_muat: 'Gudang ' + c.nama + ', Cakung',
      jenis_barang: c.kode === 'KMP' ? 'Kimia non-B3' : c.kode === 'APS' ? 'Obat & alkes' : 'Barang konsumsi',
      jenis_kendaraan: route.jenis_kendaraan, status, created_by: users.ADMIN_ORDER.id,
      created_at: new Date(d.getTime() - 86400000 + 9 * 3600000)
    });
    const drops = [];
    const used = new Set();
    for (let i = 0; i < nDrops; i++) {
      let dp; do { dp = pick(route.dps); } while (used.has(dp.id) && used.size < route.dps.length);
      used.add(dp.id);
      const startH = 7 + Math.floor(rnd() * 5);
      const od = await ins('order_drop', {
        order_id: o.id, drop_point_id: dp.id, nama_penerima: pick(penerima),
        alamat: 'Jl. ' + dp.nama_zona + ' Raya No. ' + (10 + Math.floor(rnd() * 180)), lat: Number(dp.lat) + (rnd() - 0.5) * 0.01, lng: Number(dp.lng) + (rnd() - 0.5) * 0.01,
        pic_penerima: 'Bpk/Ibu ' + pick(['Hasan', 'Rini', 'Toni', 'Mega', 'Andi', 'Sri']) + ' · 08' + Math.floor(1e9 + rnd() * 8e9),
        jendela_mulai: time(startH), jendela_selesai: time(startH + 3), koli: 10 + Math.floor(rnd() * 60),
        berat_kg: 150 + Math.floor(rnd() * 650), volume_m3: Math.round((1 + rnd() * 3) * 10) / 10, tarif_drop: dp.jual
      });
      drops.push({ ...od, dp });
    }
    return { o, drops };
  }

  async function createTrip(d, route, orderPack, unitNo, drvName, stage) {
    const key = yymmdd(d);
    tripSeq[key] = (tripSeq[key] || 0) + 1;
    const allDrops = orderPack.flatMap((p) => p.drops).sort((a, b) => a.dp.urutan_standar - b.dp.urutan_standar);
    const km = Math.max(...allDrops.map((x) => Number(x.dp.jarak_dari_pool_km))) * 2;
    const pend = route.jualRute + allDrops.reduce((s, x) => s + x.dp.jual, 0);
    const biaya = route.biayaRute + allDrops.reduce((s, x) => s + x.dp.biaya, 0);
    const u = unitNo ? units[unitNo] : null;
    const dr = drvName ? drv[drvName] : null;
    const statusMap = { plan: 'direncanakan', alloc: 'teralokasi', run: 'berangkat', back: 'kembali', closed: 'ditutup' };
    const berangkat = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 6, 20 + Math.floor(rnd() * 30));
    const t = await ins('trip', {
      no_trip: `TRP-CKG-${key}-${pad(tripSeq[key], 2)}`, pool_id: pl.CKG.id, rute_id: route.id,
      unit_id: u ? u.id : null, pengemudi_id: dr ? dr.id : null, tanggal: ymd(d), status: statusMap[stage],
      km_rencana: km, km_aktual: stage === 'closed' ? Math.round(km * (0.98 + rnd() * 0.12)) : null,
      odometer_awal: ['run', 'back', 'closed'].includes(stage) ? u.odometer : null,
      odometer_akhir: ['back', 'closed'].includes(stage) ? u.odometer + Math.round(km) : null,
      pendapatan_est: pend, biaya_est: biaya,
      berangkat_at: ['run', 'back', 'closed'].includes(stage) ? berangkat : null,
      kembali_at: ['back', 'closed'].includes(stage) ? new Date(berangkat.getTime() + 8.5 * 3600000) : null
    });
    // stop
    const stops = [];
    let clock = berangkat.getTime() + 50 * 60000;
    for (const [i, x] of allDrops.entries()) {
      clock += (35 + rnd() * 30) * 60000;
      const jm = x.jendela_selesai.split(':').map(Number);
      const late = rnd() < 0.07;
      const tiba = new Date(late ? new Date(d.getFullYear(), d.getMonth(), d.getDate(), jm[0], jm[1]).getTime() + 25 * 60000 : Math.min(clock, new Date(d.getFullYear(), d.getMonth(), d.getDate(), jm[0], jm[1]).getTime() - 20 * 60000));
      let st = 'menunggu', tb = null, sl = null;
      const doneCount = stage === 'run' ? Math.floor(allDrops.length / 2) : allDrops.length;
      if (['run', 'back', 'closed'].includes(stage) && i < doneCount) { st = rnd() < 0.08 ? 'dengan_catatan' : 'terkirim'; tb = tiba; sl = new Date(tiba.getTime() + 20 * 60000); }
      else if (stage === 'run' && i === doneCount) st = 'berikutnya';
      const s = await ins('trip_stop', { trip_id: t.id, order_drop_id: x.id, urutan: i + 1, eta: tiba, tiba: tb, selesai: sl, status: st });
      stops.push({ ...s, x });
    }
    if (stage === 'plan') return t;
    // WA
    await ins('notifikasi_wa', {
      trip_id: t.id, pengemudi_id: dr.id, jenis: 'penugasan', tujuan: dr.no_whatsapp,
      isi: `Penugasan ${t.no_trip}`, status: stage === 'alloc' ? 'dibaca' : 'dikonfirmasi',
      waktu_kirim: new Date(d.getTime() - 86400000 + 15 * 3600000), waktu_baca: new Date(d.getTime() - 86400000 + 15.2 * 3600000),
      balasan: stage === 'alloc' ? null : 'SIAP'
    });
    if (stage === 'alloc') return t;
    // P2H
    const p = await ins('p2h', { trip_id: t.id, unit_id: u.id, pengemudi_id: dr.id, waktu: new Date(berangkat.getTime() - 25 * 60000), odometer: u.odometer, hasil: 'layak' });
    for (const [item, kritis] of [['Rem kaki berfungsi', true], ['Rem tangan berfungsi', true], ['Tekanan angin semua ban', true], ['Lampu utama dan rem', true], ['Level oli mesin', false], ['Air radiator', false], ['Klakson', false], ['Dokumen STNK & KIR', true]]) {
      await ins('p2h_item', { p2h_id: p.id, item, kritis, hasil: 'baik' });
    }
    // SPK & SA
    for (const pack of orderPack) {
      spkSeq++;
      const spk = await ins('spk', { no_spk: `SPK-CKG-${key}-${pad(spkSeq, 4)}`, trip_id: t.id, order_id: pack.o.id, terbit: new Date(berangkat.getTime() - 40 * 60000) });
      for (const s of stops.filter((z) => z.x.order_id === pack.o.id)) {
        saSeq++;
        const done = ['terkirim', 'dengan_catatan'].includes(s.status);
        const koliTerima = s.status === 'dengan_catatan' ? s.x.koli - 2 : s.x.koli;
        const sa = await ins('surat_angkut', {
          no_sa: `SA-CKG-${key}-${pad(saSeq, 4)}`, spk_id: spk.id, trip_stop_id: s.id, koli_kirim: s.x.koli,
          koli_terima: done ? koliTerima : null, status: done ? (s.status === 'dengan_catatan' ? 'dengan_catatan' : 'diterima') : 'terbit',
          penerima: done ? s.x.nama_penerima + ' · Bpk ' + pick(['Hasan', 'Toni', 'Andi']) + ' (gudang)' : null,
          lat: done ? s.x.lat : null, lng: done ? s.x.lng : null, waktu_ttd: done ? s.selesai : null,
          fisik_kembali: stage === 'closed' && (Date.now() - d.getTime()) > 3 * 86400000 ? ymd(new Date(d.getTime() + 2 * 86400000)) : null
        });
        if (s.status === 'dengan_catatan') await ins('berita_acara', { sa_id: sa.id, jenis: 'kurang', keterangan: '2 koli kurang saat hitung bersama penerima', created_at: s.selesai });
      }
    }
    // uang jalan
    const items = [['BBM', 'per_km', Math.round(km * 1450 / 1000) * 1000], ['Tol', 'tetap', 96000], ['Parkir', 'per_drop', allDrops.length * 5000], ['Makan', 'borongan', 60000]];
    const totalCair = items.reduce((a, b) => a + b[2], 0);
    const closed = stage === 'closed';
    const aktualItems = items.map(([pos, dasar, n]) => [pos, dasar, n, closed ? (pos === 'BBM' ? n - Math.round(rnd() * 20) * 1000 : pos === 'Parkir' ? n - 5000 * Math.floor(rnd() * 2) : n) : null]);
    const totalAktual = closed ? aktualItems.reduce((a, b) => a + b[3], 0) : null;
    const uj = await ins('uang_jalan', {
      trip_id: t.id, pengemudi_id: dr.id, total_cair: totalCair, total_aktual: totalAktual, selisih: closed ? totalCair - totalAktual : null,
      metode: 'tunai', status: closed ? 'selesai' : 'cair', disetujui_oleh: users.KEPALA_POOL.id, cair_at: new Date(berangkat.getTime() - 30 * 60000)
    });
    for (const [pos, dasar, n, a] of aktualItems) {
      await ins('uang_jalan_item', { uang_jalan_id: uj.id, pos, dasar, nominal_standar: n, nominal_aktual: a, bukti_url: closed ? 'NOTA-' + pos.toUpperCase().slice(0, 3) + '-' + String(t.id).padStart(4, '0') : null });
    }
    if (closed) {
      await q("UPDATE orders SET status='terkirim' WHERE id = ANY($1)", [orderPack.map((x) => x.o.id)]);
    }
    return t;
  }

  for (let off = -30; off <= -1; off++) {
    const d = day(off);
    if (d.getDay() === 0) continue;
    const nTrips = 3 + Math.floor(rnd() * 2);
    for (let k = 0; k < nTrips; k++) {
      const route = k === 0 ? rBks : pick(routes);
      const packs = [];
      if (k === 0 && route === rBks) {
        packs.push(await createOrder(d, cust.SPN, rBks, 4, 'masuk_trip', { kontrak: ktr.id }));
      } else {
        const nOrders = 1 + Math.floor(rnd() * 2);
        for (let j = 0; j < nOrders; j++) packs.push(await createOrder(d, route === rDpk ? cust.BKM : pick(pelangganBiasa), route, 1 + Math.floor(rnd() * 2), 'masuk_trip'));
      }
      await createTrip(d, route, packs, k === 0 ? 'B 9123 KXT' : ckgUnits[1 + ((k + off + 40) % (ckgUnits.length - 1))], k === 0 ? 'Budi Santoso' : ckgDrivers[1 + ((k + off + 40) % (ckgDrivers.length - 1))], 'closed');
    }
  }
  // unit odometer naik sesuai trip historis
  await q(`UPDATE unit u SET odometer = u.odometer + COALESCE((SELECT SUM(km_aktual) FROM trip t WHERE t.unit_id = u.id AND t.status='ditutup'),0)`);
  await q("UPDATE unit SET odometer = 99350 WHERE no_polisi='B 9845 KXT'"); // lewat batas servis 100.000? (sisa 650)
  // refresh cache odometer di objek units
  for (const no of Object.keys(units)) units[no] = (await q('SELECT * FROM unit WHERE no_polisi=$1', [no])).rows[0];

  // hari ini
  const today = day(0);
  // 1) sedang jalan (dedicated)
  const p1 = await createOrder(today, cust.SPN, rBks, 4, 'masuk_trip', { kontrak: ktr.id });
  const t1 = await createTrip(today, rBks, [p1], 'B 9123 KXT', 'Budi Santoso', 'run');
  // 2) sedang jalan, multi-order
  const p2a = await createOrder(today, cust.GBT, rBks, 2, 'masuk_trip');
  const p2b = await createOrder(today, cust.STS, rBks, 1, 'masuk_trip');
  const t2 = await createTrip(today, rBks, [p2a, p2b], 'B 9407 KXT', 'Agus Gunawan', 'run');
  // 3) kembali ke pool, siap ditutup
  const p3 = await createOrder(today, cust.APS, rJkt, 3, 'masuk_trip');
  await createTrip(today, rJkt, [p3], 'B 9734 KXT', 'Dedi Kurnia', 'back');
  // 4) teralokasi, menunggu dispatch
  const p4 = await createOrder(today, cust.BKM, rDpk, 2, 'masuk_trip');
  await createTrip(today, rDpk, [p4], 'B 9518 KXT', 'Joko Susilo', 'alloc');
  // 5) direncanakan, belum alokasi
  const p5 = await createOrder(today, cust.GBT, rJkt, 2, 'masuk_trip');
  await createTrip(today, rJkt, [p5], null, null, 'plan');
  // 6) order besok: dikonfirmasi (belum trip) dan baru (perlu validasi)
  const tomorrow = day(1);
  await createOrder(tomorrow, cust.STS, rBks, 2, 'dikonfirmasi');
  await createOrder(tomorrow, cust.GBT, rBks, 1, 'dikonfirmasi');
  await createOrder(tomorrow, cust.APS, rJkt, 2, 'dikonfirmasi');
  await createOrder(tomorrow, cust.KMP, rBks, 1, 'baru');
  await createOrder(tomorrow, cust.BKM, rDpk, 2, 'menunggu_klarifikasi');

  await q("UPDATE unit SET status='jalan' WHERE no_polisi IN ('B 9123 KXT','B 9407 KXT')");

  // exception di trip berjalan
  await ins('exception_tiket', { trip_id: t2.id, jenis: 'terlambat', level: 1, keterangan: 'Antre bongkar di Grosir Bintang, ETA drop berikutnya mepet jendela', status: 'terbuka', dibuat: new Date(Date.now() - 40 * 60000) });
  await ins('exception_tiket', { trip_id: t1.id, jenis: 'berhenti_tidak_terjadwal', level: 1, keterangan: 'Diam 22 menit di Jl. Kalimalang', status: 'ditangani', dibuat: new Date(Date.now() - 95 * 60000) });

  // GPS posisi terakhir
  for (const [no, lat, lng, spd] of [['B 9123 KXT', -6.2475, 107.0012, 38], ['B 9407 KXT', -6.2401, 106.9950, 0], ['B 9734 KXT', -6.1880, 106.9120, 0]]) {
    const u = units[no];
    for (let i = 5; i >= 0; i--) {
      await ins('gps_log', { unit_id: u.id, waktu: new Date(Date.now() - i * 5 * 60000), lat: lat - i * 0.002, lng: lng - i * 0.003, kecepatan: i === 0 ? spd : 30 + Math.floor(rnd() * 20), odometer: u.odometer + 20 - i });
    }
  }

  // servis
  await ins('work_order', { no_wo: 'WO-CKG-2610-001', unit_id: units['B 9622 KXT'].id, jenis_servis: 'Cek dan setel rem, ganti kampas', km_jatuh_tempo: 100000, jadwal: ymd(day(-1)), bengkel: 'Bengkel internal Cakung', status: 'di_bengkel' });
  await ins('work_order', { no_wo: 'WO-CKG-2610-002', unit_id: units['B 9061 KXT'].id, jenis_servis: 'Servis berkala 120.000 km', km_jatuh_tempo: 120000, jadwal: ymd(day(-12)), bengkel: 'Bengkel internal Cakung', biaya: 2850000, status: 'selesai' });

  // ---------- rekonsiliasi & invoice ----------
  async function makeRekon(c, from, to, status, withInvoice) {
    const sas = (await q(`
      SELECT sa.id, od.tarif_drop FROM surat_angkut sa
      JOIN trip_stop ts ON ts.id = sa.trip_stop_id JOIN order_drop od ON od.id = ts.order_drop_id
      JOIN orders o ON o.id = od.order_id JOIN trip t ON t.id = ts.trip_id
      WHERE o.pelanggan_id = $1 AND t.tanggal BETWEEN $2 AND $3 AND sa.status IN ('diterima','dengan_catatan') AND sa.status_tagih='belum'
      ORDER BY sa.id`, [c.id, ymd(from), ymd(to)])).rows;
    if (!sas.length) return null;
    const no = 'REK-' + c.kode + '-' + yymmdd(to);
    const r = await ins('rekonsiliasi', { no_rek: no, pelanggan_id: c.id, periode_mulai: ymd(from), periode_akhir: ymd(to), batas_respons: ymd(new Date(to.getTime() + 7 * 86400000)), status });
    let total = 0;
    for (const [i, s] of sas.entries()) {
      let st = withInvoice ? 'disetujui' : 'siap', sang = null, kor = null;
      if (!withInvoice && status === 'pencocokan') {
        st = i === 1 ? 'disanggah' : i === 4 ? 'ditahan' : 'disetujui';
        if (i === 1) sang = 'Koli diterima 38, bukan 40; berita acara terlampir';
      }
      await ins('rekonsiliasi_item', { rekonsiliasi_id: r.id, sa_id: s.id, nilai: s.tarif_drop, status: st, sanggahan: sang, koreksi: kor });
      if (st !== 'dibatalkan') total += s.tarif_drop;
    }
    await q("UPDATE surat_angkut SET status_tagih=$2 WHERE id = ANY($1)", [sas.map((s) => s.id), withInvoice ? 'ditagih' : 'rekonsiliasi']);
    await q('UPDATE rekonsiliasi SET total_nilai=$2 WHERE id=$1', [r.id, total]);
    if (withInvoice) {
      const tgl = new Date(to.getTime() + 5 * 86400000);
      const pajak = Math.round(total * Number(process.env.PPN_PERSEN || 11) / 100); // tarif PPN dari .env
      await ins('invoice', {
        no_invoice: 'INV-' + yymmdd(tgl).slice(0, 4) + '-' + String(r.id).padStart(4, '0'), rekonsiliasi_id: r.id, pelanggan_id: c.id,
        tanggal: ymd(tgl), subtotal: total, pajak, total: total + pajak, jatuh_tempo: ymd(new Date(tgl.getTime() + c.top_hari * 86400000)),
        status: withInvoice
      });
    }
    return r;
  }
  await makeRekon(cust.SPN, day(-30), day(-24), 'selesai', 'lunas');
  await makeRekon(cust.GBT, day(-30), day(-17), 'selesai', 'terbit');
  await makeRekon(cust.SPN, day(-23), day(-17), 'selesai', 'terbit');
  await makeRekon(cust.SPN, day(-16), day(-10), 'pencocokan', null);

  await q(`UPDATE uang_jalan SET selisih_arah = CASE WHEN selisih > 0 THEN 'dikembalikan_pengemudi' WHEN selisih < 0 THEN 'diganti_perusahaan' ELSE 'nihil' END,
     selisih_metode='tunai', selisih_selesai_at = cair_at + interval '10 hours', selisih_selesai_oleh=$1 WHERE status='selesai'`, [users.KEPALA_POOL.id]);
  await q('COMMIT');
  console.log('Seed selesai.');
  console.log('Login contoh (kata sandi semua: Armada12345):');
  userDefs.forEach(([nama, email, role]) => console.log(`  ${email.padEnd(32)} ${role}`));
}

main()
  .catch(async (e) => { console.error(e); try { await q('ROLLBACK'); } catch (_) {} process.exitCode = 1; })
  .finally(async () => { if (client) client.release(); await pool.end(); });
