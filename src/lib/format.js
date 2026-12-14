// Helper format tampilan (dipakai di view lewat res.locals.f)

const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const HARI = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function rupiah(n) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Math.round(Number(n));
  const s = Math.abs(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (v < 0 ? '−Rp ' : 'Rp ') + s;
}

function angka(n, d = 0) {
  if (n === null || n === undefined || n === '') return '—';
  return Number(n).toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d });
}

function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(v);
}

function tanggal(v) {
  const d = toDate(v);
  if (!d || isNaN(d)) return '—';
  return `${d.getDate()} ${BULAN[d.getMonth()]} ${d.getFullYear()}`;
}

function tglPendek(v) {
  const d = toDate(v);
  if (!d || isNaN(d)) return '—';
  return `${HARI[d.getDay()]}, ${d.getDate()} ${BULAN[d.getMonth()]}`;
}

function jam(v) {
  if (!v) return '—';
  if (typeof v === 'string' && /^\d{2}:\d{2}/.test(v)) return v.slice(0, 5);
  const d = toDate(v);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function waktu(v) {
  const d = toDate(v);
  if (!d || isNaN(d)) return '—';
  return `${d.getDate()} ${BULAN[d.getMonth()]} ${jam(d)}`;
}

function isoDate(d) {
  const x = toDate(d) || new Date();
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function persen(n, d = 1) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  return angka(n, d) + '%';
}

// Label + kelas chip per status
const STATUS = {
  baru: ['Baru', 'info'],
  menunggu_klarifikasi: ['Menunggu klarifikasi', 'warn'],
  dikonfirmasi: ['Dikonfirmasi', 'ok'],
  masuk_trip: ['Masuk trip', 'info'],
  terkirim: ['Terkirim', 'ok'],
  ditolak: ['Ditolak', 'bad'],
  direncanakan: ['Direncanakan', 'mute'],
  teralokasi: ['Teralokasi', 'info'],
  berangkat: ['Sedang jalan', 'info'],
  kembali: ['Kembali ke pool', 'warn'],
  ditutup: ['Ditutup', 'ok'],
  batal: ['Batal', 'mute'],
  menunggu: ['Menunggu', 'mute'],
  berikutnya: ['Berikutnya', 'info'],
  dengan_catatan: ['Dengan catatan', 'warn'],
  gagal: ['Gagal', 'bad'],
  belum_dikirim: ['Belum dikirim', 'mute'],
  dibaca: ['Dibaca', 'info'],
  terbit: ['Terbit', 'mute'],
  diterima: ['Diterima', 'ok'],
  belum_cair: ['Belum cair', 'mute'],
  disetujui: ['Disetujui', 'ok'],
  cair: ['Cair', 'info'],
  dipertanggungjawabkan: ['Dipertanggungjawabkan', 'info'],
  selesai: ['Selesai', 'ok'],
  terbuka: ['Terbuka', 'bad'],
  ditangani: ['Ditangani', 'warn'],
  siap: ['Siap', 'ok'],
  jalan: ['Jalan', 'info'],
  servis: ['Servis', 'warn'],
  diblokir: ['Diblokir dokumen', 'bad'],
  aktif: ['Aktif', 'ok'],
  nonaktif: ['Nonaktif', 'mute'],
  terkunci: ['Terkunci', 'bad'],
  diundang: ['Diundang', 'warn'],
  draf: ['Draf', 'mute'],
  arsip: ['Arsip', 'mute'],
  menunggu_konfirmasi: ['Menunggu konfirmasi', 'warn'],
  berakhir: ['Berakhir', 'mute'],
  dijadwalkan: ['Dijadwalkan', 'info'],
  di_bengkel: ['Di bengkel', 'warn'],
  kumpulkan: ['Kumpulkan SA', 'mute'],
  cek_internal: ['Cek internal', 'info'],
  statement_terkirim: ['Statement terkirim', 'info'],
  pencocokan: ['Pencocokan pelanggan', 'warn'],
  disanggah: ['Disanggah', 'bad'],
  dikoreksi: ['Dikoreksi', 'info'],
  ditahan: ['Ditahan', 'warn'],
  dibatalkan: ['Dibatalkan', 'mute'],
  dibayar_sebagian: ['Dibayar sebagian', 'warn'],
  lunas: ['Lunas', 'ok'],
  belum: ['Belum ditagih', 'mute'],
  rekonsiliasi: ['Dalam rekonsiliasi', 'info'],
  ditagih: ['Ditagih', 'ok'],
  layak: ['Layak jalan', 'ok'],
  tidak_layak: ['Tidak layak', 'bad']
};

function status(s) {
  const [label, cls] = STATUS[s] || [String(s || '—').replace(/_/g, ' '), 'mute'];
  return `<span class="chip ${cls}">${label}</span>`;
}

function statusLabel(s) {
  return (STATUS[s] || [String(s || '').replace(/_/g, ' ')])[0];
}

module.exports = { rupiah, angka, tanggal, tglPendek, jam, waktu, isoDate, persen, status, statusLabel, toDate, BULAN, HARI };
