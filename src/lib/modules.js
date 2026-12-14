// Daftar modul (menu) dan aksi yang berlaku.
// Kode aksi: L=lihat B=buat U=ubah H=hapus S=setujui E=ekspor
const MODULES = [
  { kode: 'DASHBOARD', nama: 'Dashboard', grup: 'Operasional', aksi: 'LE', path: '/', ikon: 'D' },
  { kode: 'ORDER', nama: 'Order masuk', grup: 'Operasional', aksi: 'LBUHE', path: '/order', ikon: '1' },
  { kode: 'PLANNING', nama: 'Perencanaan', grup: 'Operasional', aksi: 'LBUHE', path: '/perencanaan', ikon: '2' },
  { kode: 'ALOKASI', nama: 'Alokasi', grup: 'Operasional', aksi: 'LBUE', path: '/alokasi', ikon: '3' },
  { kode: 'DISPATCH', nama: 'Dispatch & uang jalan', grup: 'Operasional', aksi: 'LBUSE', path: '/dispatch', ikon: '4' },
  { kode: 'MONITORING', nama: 'Monitoring & POD', grup: 'Operasional', aksi: 'LBUE', path: '/monitoring', ikon: '5' },
  { kode: 'TUTUP_TRIP', nama: 'Tutup trip', grup: 'Operasional', aksi: 'LBUSE', path: '/tutup-trip', ikon: '7' },
  { kode: 'KPI', nama: 'Evaluasi KPI', grup: 'Operasional', aksi: 'LE', path: '/kpi', ikon: '8' },
  { kode: 'SERVIS', nama: 'Servis armada', grup: 'Operasional', aksi: 'LBUHSE', path: '/servis', ikon: 'S' },
  { kode: 'REKONSILIASI', nama: 'Rekonsiliasi tagihan', grup: 'Billing', aksi: 'LBUHSE', path: '/billing', ikon: 'R' },
  { kode: 'TARIF', nama: 'Tarif rute', grup: 'Data master', aksi: 'LBUHSE', path: '/master/tarif', ikon: 'Rp' },
  { kode: 'KONTRAK', nama: 'Kontrak dedicated', grup: 'Data master', aksi: 'LBUHSE', path: '/master/kontrak', ikon: 'K' },
  { kode: 'PELANGGAN', nama: 'Pelanggan', grup: 'Data master', aksi: 'LBUHE', path: '/master/pelanggan', ikon: 'Pl' },
  { kode: 'UNIT', nama: 'Unit & dokumen', grup: 'Data master', aksi: 'LBUHE', path: '/master/unit', ikon: 'U' },
  { kode: 'PENGEMUDI', nama: 'Pengemudi', grup: 'Data master', aksi: 'LBUHE', path: '/master/pengemudi', ikon: 'Pg' },
  { kode: 'BRANCH', nama: 'Branch', grup: 'Data master', aksi: 'LBUHE', path: '/master/branch', ikon: 'B' },
  { kode: 'POOL', nama: 'Pool', grup: 'Data master', aksi: 'LBUHE', path: '/master/pool', ikon: 'P' },
  { kode: 'PENGGUNA', nama: 'Pengguna', grup: 'Pengaturan', aksi: 'LBUHE', path: '/pengaturan/pengguna', ikon: 'Us' },
  { kode: 'PERAN', nama: 'Peran & hak akses', grup: 'Pengaturan', aksi: 'LBUH', path: '/pengaturan/peran', ikon: 'H' },
  { kode: 'AUDIT', nama: 'Log audit', grup: 'Pengaturan', aksi: 'LE', path: '/pengaturan/audit', ikon: 'A' }
];

const ACTIONS = [
  ['L', 'lihat', 'Lihat'],
  ['B', 'buat', 'Buat'],
  ['U', 'ubah', 'Ubah'],
  ['H', 'hapus', 'Hapus'],
  ['S', 'setujui', 'Setujui'],
  ['E', 'ekspor', 'Ekspor']
];

module.exports = { MODULES, ACTIONS };
