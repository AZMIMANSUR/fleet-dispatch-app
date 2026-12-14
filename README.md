# Armada · Fleet & Dispatch Management (back office)

Aplikasi back office Node.js (Express + EJS + PostgreSQL) sesuai desain UI, ERD, dan proses bisnis Fleet & Dispatch. Aplikasi pengemudi tidak termasuk; P2H dan POD diinput dari back office (dari formulir/SA fisik atau laporan pengemudi), dan tabel serta field untuk aplikasi pengemudi (PIN, perangkat, OTP) sudah tersedia.

## Menjalankan

### Dengan Docker (paling mudah)

```bash
docker compose up --build
```

Buka http://localhost:3000. Saat pertama jalan, skema dibuat dan data contoh diisi (`SEED_DEMO=1`).

### Tanpa Docker

Butuh Node.js 20+ dan PostgreSQL 14+.

```bash
cp .env.example .env          # sesuaikan DATABASE_URL dan APP_SECRET
npm install
npm run db:reset              # buat skema + data contoh (MENGHAPUS data lama)
npm run dev                   # atau: npm start
```

## Login contoh

Kata sandi semua akun: `Armada12345`. Verifikasi dua langkah memakai kode WhatsApp; selama `DEV_SHOW_OTP=1` kode ditampilkan di layar verifikasi.

| Email | Peran | Lingkup |
| --- | --- | --- |
| darto.wibowo@contoh.co.id | Super admin | Semua |
| hendra.saputra@contoh.co.id | Manajemen (lihat & ekspor) | Semua |
| rina.lestari@contoh.co.id | Kepala branch | Branch Banten |
| bambang.irawan@contoh.co.id | Kepala pool (setujui uang jalan, tutup trip) | Pool Cakung |
| sari.wulandari@contoh.co.id | Dispatcher / planner | Pool Cakung |
| fajar.nugroho@contoh.co.id | Admin order | Pool Cakung |
| dewi.anggraini@contoh.co.id | Finance & billing | Semua |
| yudi.hartono@contoh.co.id | Fleet admin | Branch DKI |

## Modul

| Menu | Isi |
| --- | --- |
| Dashboard | Order, trip, on-time, utilisasi, exception, pendapatan, SA siap tagih, piutang, status armada, peringatan dokumen/SIM/servis, kinerja per pool |
| Order masuk | Order biasa & dedicated per pool, drop point dengan koordinat atau link Google Maps, zona & tarif otomatis, validasi (kelengkapan, peta, zona, tunggakan, batas kredit), konfirmasi/klarifikasi/tolak |
| Perencanaan | Pilih drop dari order terkonfirmasi (boleh multi-order), rute tarif, estimasi pendapatan/biaya/margin, kapasitas |
| Alokasi | Unit & pengemudi yang memenuhi syarat (status, dokumen, kapasitas, SIM, bentrok jadwal); WhatsApp penugasan otomatis; revisi/batal juga dikirim |
| Dispatch | SPK per order, SA per drop (bisa dicetak), P2H (item kritis → tidak layak + work order otomatis), uang jalan (siapkan → setujui → cair), gate out dengan checklist |
| Monitoring & POD | Trip berjalan, progres, ETA vs jendela, posisi GPS terakhir, exception & eskalasi, input POD (koli, penerima, berita acara), kembali ke pool |
| Tutup trip | Pertanggungjawaban uang jalan per pos dengan unggah bukti transaksi (foto nota/struk/PDF) atau nomor nota; selisih wajib diselesaikan (aktual lebih kecil → sisa dikembalikan pengemudi, tunai/transfer/potong gaji; aktual lebih besar → kekurangan diganti perusahaan ke pengemudi); bukti transfer wajib diunggah untuk penyelesaian via transfer; cek POD, tutup trip, order otomatis "terkirim" |
| Evaluasi KPI | On-time, utilisasi, availability, load factor, DIFOT, POD ≤ 3 hari, biaya per km, tren harian, zona terlambat, kinerja pengemudi |
| Servis armada | Proyeksi batas servis terhadap km trip terjadwal, work order (masuk bengkel → selesai) |
| Rekonsiliasi tagihan | SA siap tagih per pelanggan, rekonsiliasi per periode (cek internal → statement → pencocokan), sanggah/koreksi/tahan/batal per SA, statement cetak & CSV, invoice + PPN, SA fisik kembali, status bayar |
| Data master | Tarif rute (versi draf → aktif → arsip, drop point, radius, jarak), kontrak dedicated (jadwal mingguan, drop point standar per kontrak yang bisa ditambah/diubah/diurutkan, order otomatis H-1 jam 10:00 berisi drop standar tersebut), pelanggan, unit & dokumen (foto unit per sisi dengan foto utama dan pratinjau popup; dokumen mati → unit diblokir otomatis), pengemudi, branch, pool |
| Pengaturan | Pengguna (undang via tautan aktivasi, peran, lingkup branch/pool, buka kunci, reset kata sandi/2FA, cabut sesi, nonaktifkan), peran & matriks hak akses, kebijakan keamanan, log audit |

## Keamanan

- Kata sandi bcrypt; aturan panjang, huruf+angka, riwayat 5 kata sandi, wajib ganti tiap 90 hari.
- Verifikasi dua langkah: OTP WhatsApp atau aplikasi authenticator (TOTP, secret dienkripsi AES-256-GCM); opsi "ingat perangkat" 30 hari.
- Penguncian akun setelah 5 kali salah (15 menit), rate limit login per IP, catatan setiap percobaan login.
- Sesi di PostgreSQL, berakhir setelah 30 menit tidak aktif, bisa dicabut dari akun sendiri atau oleh admin; perubahan peran/lingkup langsung mengeluarkan sesi.
- Hak akses per peran × modul × aksi (Lihat, Buat, Ubah, Hapus, Setujui, Ekspor) dan lingkup data (semua / branch / pool) dicek di server pada setiap request.
- CSRF token di semua formulir, Helmet + Content-Security-Policy tanpa script inline, cookie httpOnly/SameSite.
- Log audit tidak bisa diubah/dihapus (trigger database).
- Bukti transaksi: jenis file diperiksa dari isinya (JPG, PNG, WEBP, PDF), maks. `UPLOAD_MAX_MB` (bawaan 5 MB) per file dan 5 file per pos. File disimpan di luar folder publik dengan nama acak + hash SHA-256, hanya bisa dibuka pengguna yang login dengan akses Dispatch / Tutup trip / Rekonsiliasi di pool trip tersebut, dan terkunci (tidak bisa dihapus) setelah trip ditutup.
- Semua nilai kebijakan bisa diubah Super admin di Pengaturan → Peran & hak akses.

## Integrasi WhatsApp

- **Lapor tiba lewat WhatsApp:** pengemudi membalas `TIBA` (drop yang sedang dituju), `TIBA 2` (drop nomor 2), atau membagikan **Lokasi**. Lokasi dicatat sebagai tiba di drop terdekat bila jaraknya ≤ `WA_TIBA_RADIUS_M` (bawaan 500 m). Armada membalas konfirmasi beserta drop berikutnya; di halaman trip dan monitoring jam tiba diberi tanda "via WA". Pada mode `WA_DRIVER=log` ada tombol simulasi "WA: TIBA n".
- **POD lewat WhatsApp:** pengemudi mengirim **foto SA bertanda tangan** dengan keterangan (caption):
  ```
  POD 1
  Koli: 20
  Penerima: Ibu Wati (gudang)
  Catatan: Tidak ada | Kurang | Rusak | Tolak sebagian | Salah kirim | Tolak semua
  Keterangan: 2 dus penyok
  ```
  Data dan foto boleh dikirim terpisah (urutan bebas, maks. 60 menit). Koli selisih atau ada catatan → berita acara otomatis. Foto SA tampil di halaman trip (popup) dan juga bisa diunggah admin di form Isi POD. Balas `FORMAT` untuk contoh.
- **WA Listener bawaan (scan QR):** folder `wa-listener/` berisi layanan yang masuk ke WhatsApp dengan scan QR, mengirim pesan dari Armada, dan meneruskan balasan "SIAP" serta tanda dibaca ke webhook. Jalankan dengan `docker compose --profile wa up -d` setelah mengisi `WA_DRIVER=http`, `WA_API_TOKEN`, `WA_WEBHOOK_TOKEN`, `WA_ADMIN_PASSWORD` di `.env`. Panduan lengkap: `wa-listener/README.md`. Bila `WA_STATUS_URL` diisi, Armada menampilkan peringatan saat WhatsApp terputus.
- `WA_DRIVER=log` (bawaan): pesan hanya dicetak ke console; di halaman trip ada tombol simulasi "Dibaca" / "Balas SIAP".
- `WA_DRIVER=http`: aplikasi mengirim `POST WA_API_URL` dengan body `{ "to": "08…", "message": "…" }` dan header `Authorization: Bearer WA_API_TOKEN`; gateway membalas `{ "id": "<pesan_id>" }`. Sesuaikan `src/lib/whatsapp.js` dengan format penyedia Anda.
- Status & balasan dari gateway dikirim ke `POST /webhook/whatsapp` (header `Authorization: Bearer WA_WEBHOOK_TOKEN`):
  - `{ "pesan_id": "...", "status": "terkirim|dibaca|gagal" }`
  - `{ "dari": "62812...", "balasan": "SIAP" }` → penugasan terakhir ke nomor itu ditandai dikonfirmasi.

## Produksi

- `NODE_ENV=production`, `APP_SECRET` acak ≥ 32 karakter, `DEV_SHOW_OTP=0`, `COOKIE_SECURE=1` di belakang HTTPS, `APP_URL` sesuai domain. Aplikasi menolak start bila secret lemah atau `DEV_SHOW_OTP` aktif.
- Jalankan `npm run db:setup` (membuat skema bila belum ada dan menerapkan `db/migrations.sql`, tanpa menghapus data). Jangan memakai `db:reset` di produksi.
- Bila menjalankan lebih dari satu instance, set `JOBS=0` di semua kecuali satu (pekerjaan berkala: blokir dokumen mati, kedaluwarsa sesi, order dedicated H-1).
- Tarif PPN invoice diatur `PPN_PERSEN`; pastikan sesuai ketentuan pajak untuk jenis jasa Anda.
- File bukti transaksi disimpan di `UPLOAD_DIR` (bawaan `storage/bukti`; di Docker memakai volume `bukti`). Sertakan folder ini dalam backup bersama database.

## Struktur

```
db/schema.sql        48 tabel (36 operasional + 12 keamanan), sesuai ERD & kamus data
db/seed.js           data contoh 30 hari (trip, SA, rekonsiliasi, invoice)
src/app.js           Express, sesi, CSRF, Helmet, routing
src/middleware/      autentikasi, hak akses, lingkup pool, CSRF
src/services/        logika trip, order, tarif, kontrak, statistik KPI, job berkala
src/routes/          satu file per modul
src/views/           template EJS
storage/bukti/       file bukti transaksi & foto unit yang diunggah (tidak ikut git/zip)
public/              CSS & JS kecil (tanpa framework)
```

## Belum termasuk

- Aplikasi pengemudi (mobile) dan API-nya.
- Unggah foto POD dan tanda tangan penerima (bukti transaksi uang jalan sudah bisa diunggah).
- Peta interaktif; titik peta disimpan sebagai koordinat dan dibuka lewat Google Maps.
- Ekspor Excel per modul (statement rekonsiliasi sudah bisa diunduh CSV).
