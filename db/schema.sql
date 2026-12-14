-- Fleet & Dispatch Management · skema PostgreSQL
-- 31 tabel operasional + 12 tabel keamanan & akses (sesuai ERD dan Kamus Data)

BEGIN;

-- =========================================================
-- Keamanan: peran & modul (dibutuhkan pengguna_akses)
-- =========================================================
CREATE TABLE peran (
  id               BIGSERIAL PRIMARY KEY,
  kode             VARCHAR(30)  NOT NULL UNIQUE,
  nama             VARCHAR(60)  NOT NULL,
  deskripsi        TEXT,
  lingkup_default  VARCHAR(10)  NOT NULL CHECK (lingkup_default IN ('semua','branch','pool')),
  sistem           BOOLEAN      NOT NULL DEFAULT FALSE,
  status           VARCHAR(20)  NOT NULL DEFAULT 'aktif',
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE modul (
  id            BIGSERIAL PRIMARY KEY,
  kode          VARCHAR(30) NOT NULL UNIQUE,
  nama          VARCHAR(60) NOT NULL,
  grup          VARCHAR(30) NOT NULL,
  aksi_berlaku  VARCHAR(20) NOT NULL,
  urutan        INT NOT NULL
);

CREATE TABLE hak_akses (
  id        BIGSERIAL PRIMARY KEY,
  peran_id  BIGINT NOT NULL REFERENCES peran(id) ON DELETE CASCADE,
  modul_id  BIGINT NOT NULL REFERENCES modul(id) ON DELETE CASCADE,
  lihat     BOOLEAN NOT NULL DEFAULT FALSE,
  buat      BOOLEAN NOT NULL DEFAULT FALSE,
  ubah      BOOLEAN NOT NULL DEFAULT FALSE,
  hapus     BOOLEAN NOT NULL DEFAULT FALSE,
  setujui   BOOLEAN NOT NULL DEFAULT FALSE,
  ekspor    BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (peran_id, modul_id)
);

-- =========================================================
-- Organisasi, pengguna & armada
-- =========================================================
CREATE TABLE branch (
  id         BIGSERIAL PRIMARY KEY,
  kode       VARCHAR(10)  NOT NULL UNIQUE,
  nama       VARCHAR(100) NOT NULL,
  alamat     TEXT NOT NULL,
  pic        VARCHAR(100) NOT NULL,
  email      VARCHAR(150),
  telp       VARCHAR(30),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE pool (
  id         BIGSERIAL PRIMARY KEY,
  branch_id  BIGINT NOT NULL REFERENCES branch(id),
  kode       VARCHAR(10)  NOT NULL UNIQUE,
  nama       VARCHAR(100) NOT NULL,
  alamat     TEXT NOT NULL,
  pic        VARCHAR(100) NOT NULL,
  email      VARCHAR(150),
  telp       VARCHAR(30),
  status     VARCHAR(20) NOT NULL DEFAULT 'aktif',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE pengguna_akses (
  id                BIGSERIAL PRIMARY KEY,
  nama              VARCHAR(100) NOT NULL,
  email             VARCHAR(150) NOT NULL UNIQUE,
  password_hash     VARCHAR(255),
  peran_id          BIGINT NOT NULL REFERENCES peran(id),
  lingkup           VARCHAR(10) NOT NULL CHECK (lingkup IN ('semua','branch','pool')),
  branch_id         BIGINT REFERENCES branch(id),
  pool_id           BIGINT REFERENCES pool(id),
  mfa_aktif         BOOLEAN NOT NULL DEFAULT FALSE,
  gagal_login       INT NOT NULL DEFAULT 0,
  terkunci_sampai   TIMESTAMPTZ,
  password_diganti  DATE,
  login_terakhir    TIMESTAMPTZ,
  status            VARCHAR(20) NOT NULL DEFAULT 'aktif'
                    CHECK (status IN ('aktif','terkunci','diundang','nonaktif')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (lingkup <> 'branch' OR branch_id IS NOT NULL),
  CHECK (lingkup <> 'pool' OR pool_id IS NOT NULL)
);

CREATE TABLE pelanggan (
  id            BIGSERIAL PRIMARY KEY,
  kode          VARCHAR(20)  NOT NULL UNIQUE,
  nama          VARCHAR(150) NOT NULL,
  alamat        TEXT NOT NULL,
  kontak        VARCHAR(100) NOT NULL,
  batas_kredit  NUMERIC(15,2),
  top_hari      INT NOT NULL DEFAULT 30,
  siklus_tagih  VARCHAR(20) NOT NULL DEFAULT 'mingguan',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE unit (
  id                  BIGSERIAL PRIMARY KEY,
  pool_id             BIGINT NOT NULL REFERENCES pool(id),
  no_polisi           VARCHAR(15) NOT NULL UNIQUE,
  jenis               VARCHAR(30) NOT NULL,
  kapasitas_kg        INT NOT NULL,
  kapasitas_m3        NUMERIC(6,2) NOT NULL,
  odometer            INT NOT NULL DEFAULT 0,
  interval_servis_km  INT NOT NULL DEFAULT 10000,
  status              VARCHAR(20) NOT NULL DEFAULT 'siap'
                      CHECK (status IN ('siap','jalan','servis','diblokir')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE dokumen_unit (
  id              BIGSERIAL PRIMARY KEY,
  unit_id         BIGINT NOT NULL REFERENCES unit(id) ON DELETE CASCADE,
  jenis           VARCHAR(20) NOT NULL,
  nomor           VARCHAR(50) NOT NULL,
  berlaku_sampai  DATE NOT NULL
);

-- Foto fisik unit (depan, belakang, samping, kabin, bak) untuk identifikasi & kondisi
CREATE TABLE IF NOT EXISTS foto_unit (
  id             BIGSERIAL PRIMARY KEY,
  unit_id        BIGINT NOT NULL REFERENCES unit(id) ON DELETE CASCADE,
  sisi           VARCHAR(20) NOT NULL DEFAULT 'lainnya'
                 CHECK (sisi IN ('depan','belakang','kiri','kanan','kabin','bak','lainnya')),
  keterangan     VARCHAR(150),
  utama          BOOLEAN NOT NULL DEFAULT false,
  nama_file      VARCHAR(120) NOT NULL,
  file_key       VARCHAR(80)  NOT NULL UNIQUE,
  mime           VARCHAR(40)  NOT NULL,
  ukuran         INT NOT NULL CHECK (ukuran > 0),
  sha256         CHAR(64) NOT NULL,
  diunggah_oleh  BIGINT REFERENCES pengguna_akses(id),
  diunggah_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_foto_unit ON foto_unit (unit_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_foto_unit_utama ON foto_unit (unit_id) WHERE utama;

CREATE TABLE pengemudi (
  id             BIGSERIAL PRIMARY KEY,
  pool_id        BIGINT NOT NULL REFERENCES pool(id),
  unit_tetap_id  BIGINT REFERENCES unit(id),
  nama           VARCHAR(100) NOT NULL,
  no_whatsapp    VARCHAR(20) NOT NULL UNIQUE,
  sim_golongan   VARCHAR(10) NOT NULL,
  sim_berlaku    DATE NOT NULL,
  pin_hash       VARCHAR(255),
  perangkat_id   VARCHAR(100),
  status         VARCHAR(20) NOT NULL DEFAULT 'aktif',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =========================================================
-- Rute, tarif & kontrak
-- =========================================================
CREATE TABLE rute (
  id               BIGSERIAL PRIMARY KEY,
  pool_id          BIGINT NOT NULL REFERENCES pool(id),
  pelanggan_id     BIGINT REFERENCES pelanggan(id),
  kode             VARCHAR(30) NOT NULL UNIQUE,
  nama             VARCHAR(100) NOT NULL,
  jenis_kendaraan  VARCHAR(30) NOT NULL,
  skema_tarif      VARCHAR(20) NOT NULL DEFAULT 'rit_drop',
  status           VARCHAR(20) NOT NULL DEFAULT 'aktif'
);

CREATE TABLE tarif_versi (
  id                BIGSERIAL PRIMARY KEY,
  rute_id           BIGINT NOT NULL REFERENCES rute(id) ON DELETE CASCADE,
  versi             INT NOT NULL,
  tarif_jual_rute   NUMERIC(15,2) NOT NULL,
  tarif_biaya_rute  NUMERIC(15,2) NOT NULL,
  berlaku_dari      DATE NOT NULL,
  berlaku_sampai    DATE,
  status            VARCHAR(20) NOT NULL DEFAULT 'draf' CHECK (status IN ('draf','aktif','arsip')),
  UNIQUE (rute_id, versi)
);

CREATE TABLE drop_point (
  id                  BIGSERIAL PRIMARY KEY,
  rute_id             BIGINT NOT NULL REFERENCES rute(id) ON DELETE CASCADE,
  nama_zona           VARCHAR(100) NOT NULL,
  lat                 NUMERIC(10,7) NOT NULL,
  lng                 NUMERIC(10,7) NOT NULL,
  radius_km           NUMERIC(5,2) NOT NULL DEFAULT 3,
  urutan_standar      INT NOT NULL,
  jarak_dari_pool_km  NUMERIC(7,2) NOT NULL DEFAULT 0
);

CREATE TABLE tarif_drop (
  id              BIGSERIAL PRIMARY KEY,
  tarif_versi_id  BIGINT NOT NULL REFERENCES tarif_versi(id) ON DELETE CASCADE,
  drop_point_id   BIGINT NOT NULL REFERENCES drop_point(id) ON DELETE CASCADE,
  tarif_jual      NUMERIC(15,2) NOT NULL,
  tarif_biaya     NUMERIC(15,2) NOT NULL,
  UNIQUE (tarif_versi_id, drop_point_id)
);

CREATE TABLE kontrak_dedicated (
  id                   BIGSERIAL PRIMARY KEY,
  nomor                VARCHAR(30) NOT NULL UNIQUE,
  pelanggan_id         BIGINT NOT NULL REFERENCES pelanggan(id),
  pool_id              BIGINT NOT NULL REFERENCES pool(id),
  rute_id              BIGINT NOT NULL REFERENCES rute(id),
  unit_id              BIGINT REFERENCES unit(id),
  pengemudi_id         BIGINT REFERENCES pengemudi(id),
  periode_mulai        DATE NOT NULL,
  periode_akhir        DATE NOT NULL,
  tarif_rit            NUMERIC(15,2) NOT NULL,
  tarif_drop           NUMERIC(15,2) NOT NULL,
  tarif_drop_tambahan  NUMERIC(15,2) NOT NULL,
  min_drop_per_rit     INT NOT NULL DEFAULT 1,
  sla_ontime           NUMERIC(5,2) NOT NULL DEFAULT 95,
  status               VARCHAR(30) NOT NULL DEFAULT 'draf'
);

CREATE TABLE jadwal_kontrak (
  id          BIGSERIAL PRIMARY KEY,
  kontrak_id  BIGINT NOT NULL REFERENCES kontrak_dedicated(id) ON DELETE CASCADE,
  hari        SMALLINT NOT NULL CHECK (hari BETWEEN 1 AND 7), -- 1 = Senin
  jam_muat    TIME NOT NULL,
  jumlah_rit  INT NOT NULL DEFAULT 1
);

-- Drop point standar per kontrak dedicated: penerima tetap yang dikirim setiap rit
CREATE TABLE IF NOT EXISTS kontrak_drop (
  id               BIGSERIAL PRIMARY KEY,
  kontrak_id       BIGINT NOT NULL REFERENCES kontrak_dedicated(id) ON DELETE CASCADE,
  urutan           INT NOT NULL,
  nama_penerima    VARCHAR(150) NOT NULL,
  alamat           TEXT NOT NULL DEFAULT '',
  lat              NUMERIC(10,7),
  lng              NUMERIC(10,7),
  pic_penerima     VARCHAR(150) NOT NULL DEFAULT '',
  jendela_mulai    TIME NOT NULL DEFAULT '07:00',
  jendela_selesai  TIME NOT NULL DEFAULT '11:00',
  koli             INT NOT NULL DEFAULT 0,
  berat_kg         NUMERIC(10,2) NOT NULL DEFAULT 0,
  UNIQUE (kontrak_id, urutan)
);

-- =========================================================
-- Order & trip
-- =========================================================
CREATE TABLE orders (
  id               BIGSERIAL PRIMARY KEY,
  no_order         VARCHAR(30) NOT NULL UNIQUE,
  pool_id          BIGINT NOT NULL REFERENCES pool(id),
  pelanggan_id     BIGINT NOT NULL REFERENCES pelanggan(id),
  kontrak_id       BIGINT REFERENCES kontrak_dedicated(id),
  tipe             VARCHAR(10) NOT NULL CHECK (tipe IN ('biasa','dedicated')),
  no_po            VARCHAR(50),
  jadwal_muat      TIMESTAMPTZ NOT NULL,
  lokasi_muat      TEXT NOT NULL,
  jenis_barang     VARCHAR(50) NOT NULL,
  jenis_kendaraan  VARCHAR(30) NOT NULL,
  catatan          TEXT,
  status           VARCHAR(30) NOT NULL DEFAULT 'baru'
                   CHECK (status IN ('baru','menunggu_klarifikasi','dikonfirmasi','masuk_trip','terkirim','ditolak')),
  created_by       BIGINT REFERENCES pengguna_akses(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_drop (
  id               BIGSERIAL PRIMARY KEY,
  order_id         BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  drop_point_id    BIGINT REFERENCES drop_point(id),
  nama_penerima    VARCHAR(150) NOT NULL,
  alamat           TEXT NOT NULL,
  lat              NUMERIC(10,7),
  lng              NUMERIC(10,7),
  pic_penerima     VARCHAR(100) NOT NULL,
  jendela_mulai    TIME NOT NULL,
  jendela_selesai  TIME NOT NULL,
  koli             INT NOT NULL,
  berat_kg         NUMERIC(10,2) NOT NULL,
  volume_m3        NUMERIC(8,2),
  tarif_drop       NUMERIC(15,2) NOT NULL DEFAULT 0
);

CREATE TABLE trip (
  id              BIGSERIAL PRIMARY KEY,
  no_trip         VARCHAR(30) NOT NULL UNIQUE,
  pool_id         BIGINT NOT NULL REFERENCES pool(id),
  rute_id         BIGINT NOT NULL REFERENCES rute(id),
  unit_id         BIGINT REFERENCES unit(id),
  pengemudi_id    BIGINT REFERENCES pengemudi(id),
  tanggal         DATE NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'direncanakan'
                  CHECK (status IN ('direncanakan','teralokasi','berangkat','kembali','ditutup','batal')),
  km_rencana      NUMERIC(7,2) NOT NULL DEFAULT 0,
  km_aktual       NUMERIC(7,2),
  odometer_awal   INT,
  odometer_akhir  INT,
  pendapatan_est  NUMERIC(15,2) NOT NULL DEFAULT 0,
  biaya_est       NUMERIC(15,2) NOT NULL DEFAULT 0,
  berangkat_at    TIMESTAMPTZ,
  kembali_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE trip_stop (
  id             BIGSERIAL PRIMARY KEY,
  trip_id        BIGINT NOT NULL REFERENCES trip(id) ON DELETE CASCADE,
  order_drop_id  BIGINT NOT NULL UNIQUE REFERENCES order_drop(id),
  urutan         INT NOT NULL,
  eta            TIMESTAMPTZ,
  tiba           TIMESTAMPTZ,
  selesai        TIMESTAMPTZ,
  status         VARCHAR(20) NOT NULL DEFAULT 'menunggu'
                 CHECK (status IN ('menunggu','berikutnya','terkirim','dengan_catatan','gagal')),
  tiba_via       VARCHAR(10) CHECK (tiba_via IN ('manual','wa','lokasi_wa','pod')),
  tiba_lat       NUMERIC(10,7),
  tiba_lng       NUMERIC(10,7)
);

CREATE TABLE notifikasi_wa (
  id            BIGSERIAL PRIMARY KEY,
  trip_id       BIGINT REFERENCES trip(id) ON DELETE CASCADE,
  pengemudi_id  BIGINT REFERENCES pengemudi(id),
  jenis         VARCHAR(20) NOT NULL,
  tujuan        VARCHAR(30) NOT NULL,
  isi           TEXT NOT NULL,
  pesan_id      VARCHAR(100),
  status        VARCHAR(20) NOT NULL DEFAULT 'belum_dikirim'
                CHECK (status IN ('belum_dikirim','terkirim','dibaca','dikonfirmasi','gagal')),
  waktu_kirim   TIMESTAMPTZ,
  waktu_baca    TIMESTAMPTZ,
  balasan       VARCHAR(255)
);

-- =========================================================
-- Dispatch & eksekusi
-- =========================================================
CREATE TABLE p2h (
  id            BIGSERIAL PRIMARY KEY,
  trip_id       BIGINT NOT NULL REFERENCES trip(id) ON DELETE CASCADE,
  unit_id       BIGINT NOT NULL REFERENCES unit(id),
  pengemudi_id  BIGINT NOT NULL REFERENCES pengemudi(id),
  waktu         TIMESTAMPTZ NOT NULL DEFAULT now(),
  odometer      INT NOT NULL,
  hasil         VARCHAR(20) NOT NULL CHECK (hasil IN ('layak','tidak_layak'))
);

CREATE TABLE p2h_item (
  id        BIGSERIAL PRIMARY KEY,
  p2h_id    BIGINT NOT NULL REFERENCES p2h(id) ON DELETE CASCADE,
  item      VARCHAR(100) NOT NULL,
  kritis    BOOLEAN NOT NULL DEFAULT FALSE,
  hasil     VARCHAR(10) NOT NULL CHECK (hasil IN ('baik','temuan')),
  foto_url  VARCHAR(255)
);

CREATE TABLE spk (
  id        BIGSERIAL PRIMARY KEY,
  no_spk    VARCHAR(30) NOT NULL UNIQUE,
  trip_id   BIGINT NOT NULL REFERENCES trip(id) ON DELETE CASCADE,
  order_id  BIGINT NOT NULL REFERENCES orders(id),
  terbit    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (trip_id, order_id)
);

CREATE TABLE surat_angkut (
  id             BIGSERIAL PRIMARY KEY,
  no_sa          VARCHAR(30) NOT NULL UNIQUE,
  spk_id         BIGINT NOT NULL REFERENCES spk(id) ON DELETE CASCADE,
  trip_stop_id   BIGINT NOT NULL UNIQUE REFERENCES trip_stop(id) ON DELETE CASCADE,
  koli_kirim     INT NOT NULL,
  koli_terima    INT,
  status         VARCHAR(20) NOT NULL DEFAULT 'terbit'
                 CHECK (status IN ('terbit','diterima','dengan_catatan','ditolak')),
  penerima       VARCHAR(100),
  ttd_url        VARCHAR(255),
  lat            NUMERIC(10,7),
  lng            NUMERIC(10,7),
  waktu_ttd      TIMESTAMPTZ,
  fisik_kembali  DATE,
  status_tagih   VARCHAR(20) NOT NULL DEFAULT 'belum'
                 CHECK (status_tagih IN ('belum','rekonsiliasi','ditagih'))
);

-- Foto SA bertanda tangan (bukti POD), dari WhatsApp pengemudi atau unggahan admin
CREATE TABLE IF NOT EXISTS pod_foto (
  id             BIGSERIAL PRIMARY KEY,
  trip_stop_id   BIGINT NOT NULL REFERENCES trip_stop(id) ON DELETE CASCADE,
  sumber         VARCHAR(10) NOT NULL DEFAULT 'manual' CHECK (sumber IN ('wa','manual')),
  nama_file      VARCHAR(120) NOT NULL,
  file_key       VARCHAR(80)  NOT NULL UNIQUE,
  mime           VARCHAR(40)  NOT NULL,
  ukuran         INT NOT NULL CHECK (ukuran > 0),
  sha256         CHAR(64) NOT NULL,
  pengemudi_id   BIGINT REFERENCES pengemudi(id),
  diunggah_oleh  BIGINT REFERENCES pengguna_akses(id),
  diunggah_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_pod_foto_stop ON pod_foto (trip_stop_id);

-- POD lewat WhatsApp yang belum lengkap (data atau foto SA belum dikirim), satu per pengemudi
CREATE TABLE IF NOT EXISTS wa_pod_draft (
  pengemudi_id   BIGINT PRIMARY KEY REFERENCES pengemudi(id) ON DELETE CASCADE,
  trip_stop_id   BIGINT REFERENCES trip_stop(id) ON DELETE CASCADE,
  data           JSONB,
  foto           JSONB,
  diperbarui_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE berita_acara (
  id          BIGSERIAL PRIMARY KEY,
  sa_id       BIGINT NOT NULL REFERENCES surat_angkut(id) ON DELETE CASCADE,
  jenis       VARCHAR(30) NOT NULL,
  keterangan  TEXT NOT NULL,
  foto_url    VARCHAR(255),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE uang_jalan (
  id             BIGSERIAL PRIMARY KEY,
  trip_id        BIGINT NOT NULL UNIQUE REFERENCES trip(id) ON DELETE CASCADE,
  pengemudi_id   BIGINT NOT NULL REFERENCES pengemudi(id),
  total_cair     NUMERIC(15,2) NOT NULL DEFAULT 0,
  total_aktual   NUMERIC(15,2),
  selisih        NUMERIC(15,2),
  metode         VARCHAR(10) NOT NULL DEFAULT 'tunai' CHECK (metode IN ('tunai','transfer')),
  status         VARCHAR(30) NOT NULL DEFAULT 'belum_cair'
                 CHECK (status IN ('belum_cair','disetujui','cair','dipertanggungjawabkan','selesai')),
  disetujui_oleh BIGINT REFERENCES pengguna_akses(id),
  cair_at        TIMESTAMPTZ,
  -- penyelesaian selisih: aktual < cair -> pengemudi mengembalikan; aktual > cair -> perusahaan mengganti
  selisih_arah        VARCHAR(30) CHECK (selisih_arah IN ('dikembalikan_pengemudi','diganti_perusahaan','nihil')),
  selisih_metode      VARCHAR(10) CHECK (selisih_metode IN ('tunai','transfer','potong_gaji')),
  selisih_selesai_at  TIMESTAMPTZ,
  selisih_selesai_oleh BIGINT REFERENCES pengguna_akses(id),
  selisih_catatan     VARCHAR(255)
);

CREATE TABLE uang_jalan_item (
  id               BIGSERIAL PRIMARY KEY,
  uang_jalan_id    BIGINT NOT NULL REFERENCES uang_jalan(id) ON DELETE CASCADE,
  pos              VARCHAR(20) NOT NULL,
  dasar            VARCHAR(20) NOT NULL,
  nominal_standar  NUMERIC(15,2) NOT NULL,
  nominal_aktual   NUMERIC(15,2),
  bukti_url        VARCHAR(255)
);

-- Lampiran bukti transaksi uang jalan: nota per pos, atau bukti setor/transfer penyelesaian selisih
CREATE TABLE IF NOT EXISTS bukti_transaksi (
  id                 BIGSERIAL PRIMARY KEY,
  uang_jalan_id      BIGINT NOT NULL REFERENCES uang_jalan(id) ON DELETE CASCADE,
  uang_jalan_item_id BIGINT REFERENCES uang_jalan_item(id) ON DELETE CASCADE,
  jenis              VARCHAR(10) NOT NULL CHECK (jenis IN ('pos','selisih')),
  nama_file          VARCHAR(120) NOT NULL,
  file_key           VARCHAR(80)  NOT NULL UNIQUE,
  mime               VARCHAR(40)  NOT NULL,
  ukuran             INT NOT NULL CHECK (ukuran > 0),
  sha256             CHAR(64) NOT NULL,
  diunggah_oleh      BIGINT REFERENCES pengguna_akses(id),
  diunggah_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((jenis = 'pos') = (uang_jalan_item_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ix_bukti_uj ON bukti_transaksi (uang_jalan_id);

CREATE TABLE exception_tiket (
  id          BIGSERIAL PRIMARY KEY,
  trip_id     BIGINT NOT NULL REFERENCES trip(id) ON DELETE CASCADE,
  jenis       VARCHAR(30) NOT NULL,
  level       INT NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 3),
  keterangan  TEXT,
  status      VARCHAR(20) NOT NULL DEFAULT 'terbuka' CHECK (status IN ('terbuka','ditangani','selesai')),
  dibuat      TIMESTAMPTZ NOT NULL DEFAULT now(),
  selesai     TIMESTAMPTZ
);

CREATE TABLE gps_log (
  id         BIGSERIAL PRIMARY KEY,
  unit_id    BIGINT NOT NULL REFERENCES unit(id),
  waktu      TIMESTAMPTZ NOT NULL,
  lat        NUMERIC(10,7) NOT NULL,
  lng        NUMERIC(10,7) NOT NULL,
  kecepatan  INT,
  odometer   INT
);
CREATE INDEX gps_log_unit_waktu ON gps_log (unit_id, waktu DESC);

-- =========================================================
-- Servis & billing
-- =========================================================
CREATE TABLE work_order (
  id              BIGSERIAL PRIMARY KEY,
  no_wo           VARCHAR(30) NOT NULL UNIQUE,
  unit_id         BIGINT NOT NULL REFERENCES unit(id),
  p2h_id          BIGINT REFERENCES p2h(id),
  jenis_servis    VARCHAR(100) NOT NULL,
  km_jatuh_tempo  INT,
  jadwal          DATE NOT NULL,
  bengkel         VARCHAR(100),
  biaya           NUMERIC(15,2),
  status          VARCHAR(20) NOT NULL DEFAULT 'dijadwalkan'
                  CHECK (status IN ('dijadwalkan','di_bengkel','selesai','batal'))
);

CREATE TABLE rekonsiliasi (
  id             BIGSERIAL PRIMARY KEY,
  no_rek         VARCHAR(30) NOT NULL UNIQUE,
  pelanggan_id   BIGINT NOT NULL REFERENCES pelanggan(id),
  periode_mulai  DATE NOT NULL,
  periode_akhir  DATE NOT NULL,
  batas_respons  DATE NOT NULL,
  total_nilai    NUMERIC(15,2) NOT NULL DEFAULT 0,
  status         VARCHAR(30) NOT NULL DEFAULT 'kumpulkan'
                 CHECK (status IN ('kumpulkan','cek_internal','statement_terkirim','pencocokan','selesai')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE rekonsiliasi_item (
  id               BIGSERIAL PRIMARY KEY,
  rekonsiliasi_id  BIGINT NOT NULL REFERENCES rekonsiliasi(id) ON DELETE CASCADE,
  sa_id            BIGINT NOT NULL UNIQUE REFERENCES surat_angkut(id),
  nilai            NUMERIC(15,2) NOT NULL,
  status           VARCHAR(20) NOT NULL DEFAULT 'siap'
                   CHECK (status IN ('siap','disetujui','disanggah','dikoreksi','ditahan','dibatalkan')),
  sanggahan        TEXT,
  koreksi          NUMERIC(15,2)
);

CREATE TABLE invoice (
  id               BIGSERIAL PRIMARY KEY,
  no_invoice       VARCHAR(30) NOT NULL UNIQUE,
  rekonsiliasi_id  BIGINT NOT NULL UNIQUE REFERENCES rekonsiliasi(id),
  pelanggan_id     BIGINT NOT NULL REFERENCES pelanggan(id),
  tanggal          DATE NOT NULL,
  subtotal         NUMERIC(15,2) NOT NULL,
  pajak            NUMERIC(15,2) NOT NULL,
  total            NUMERIC(15,2) NOT NULL,
  jatuh_tempo      DATE NOT NULL,
  status           VARCHAR(20) NOT NULL DEFAULT 'terbit'
                   CHECK (status IN ('terbit','dibayar_sebagian','lunas'))
);

-- =========================================================
-- Keamanan: sesi, 2FA, OTP, token, audit, kebijakan
-- =========================================================
CREATE TABLE sesi_login (
  id                  BIGSERIAL PRIMARY KEY,
  aktor_jenis         VARCHAR(10) NOT NULL CHECK (aktor_jenis IN ('pengguna','pengemudi')),
  aktor_id            BIGINT NOT NULL,
  token_hash          VARCHAR(255) NOT NULL UNIQUE,
  pool_aktif_id       BIGINT REFERENCES pool(id),
  ip                  VARCHAR(45) NOT NULL,
  user_agent          VARCHAR(255),
  mulai               TIMESTAMPTZ NOT NULL DEFAULT now(),
  aktivitas_terakhir  TIMESTAMPTZ NOT NULL DEFAULT now(),
  berakhir            TIMESTAMPTZ,
  status              VARCHAR(20) NOT NULL DEFAULT 'aktif'
                      CHECK (status IN ('aktif','keluar','kedaluwarsa','dicabut'))
);
CREATE INDEX sesi_login_aktor ON sesi_login (aktor_jenis, aktor_id, status);

CREATE TABLE perangkat_dipercaya (
  id              BIGSERIAL PRIMARY KEY,
  aktor_jenis     VARCHAR(10) NOT NULL,
  aktor_id        BIGINT NOT NULL,
  perangkat_hash  VARCHAR(255) NOT NULL,
  nama_perangkat  VARCHAR(100),
  didaftarkan     TIMESTAMPTZ NOT NULL DEFAULT now(),
  berlaku_sampai  TIMESTAMPTZ,
  status          VARCHAR(20) NOT NULL DEFAULT 'aktif'
);

CREATE TABLE mfa_faktor (
  id               BIGSERIAL PRIMARY KEY,
  pengguna_id      BIGINT NOT NULL REFERENCES pengguna_akses(id) ON DELETE CASCADE,
  jenis            VARCHAR(20) NOT NULL CHECK (jenis IN ('totp','whatsapp')),
  secret_enkripsi  VARCHAR(255),
  tujuan           VARCHAR(30),
  utama            BOOLEAN NOT NULL DEFAULT TRUE,
  dibuat           TIMESTAMPTZ NOT NULL DEFAULT now(),
  status           VARCHAR(20) NOT NULL DEFAULT 'aktif'
);

CREATE TABLE otp_kode (
  id           BIGSERIAL PRIMARY KEY,
  aktor_jenis  VARCHAR(10) NOT NULL,
  aktor_id     BIGINT NOT NULL,
  tujuan       VARCHAR(30) NOT NULL,
  keperluan    VARCHAR(20) NOT NULL,
  kode_hash    VARCHAR(255) NOT NULL,
  kedaluwarsa  TIMESTAMPTZ NOT NULL,
  percobaan    INT NOT NULL DEFAULT 0,
  dipakai      TIMESTAMPTZ
);

CREATE TABLE token_akun (
  id           BIGSERIAL PRIMARY KEY,
  pengguna_id  BIGINT NOT NULL REFERENCES pengguna_akses(id) ON DELETE CASCADE,
  jenis        VARCHAR(20) NOT NULL CHECK (jenis IN ('undangan','reset_password')),
  token_hash   VARCHAR(255) NOT NULL UNIQUE,
  dibuat_oleh  BIGINT REFERENCES pengguna_akses(id),
  kedaluwarsa  TIMESTAMPTZ NOT NULL,
  dipakai      TIMESTAMPTZ
);

CREATE TABLE riwayat_password (
  id             BIGSERIAL PRIMARY KEY,
  pengguna_id    BIGINT NOT NULL REFERENCES pengguna_akses(id) ON DELETE CASCADE,
  password_hash  VARCHAR(255) NOT NULL,
  dibuat         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE percobaan_login (
  id           BIGSERIAL PRIMARY KEY,
  identitas    VARCHAR(150) NOT NULL,
  aktor_jenis  VARCHAR(10),
  aktor_id     BIGINT,
  ip           VARCHAR(45) NOT NULL,
  user_agent   VARCHAR(255),
  berhasil     BOOLEAN NOT NULL,
  alasan       VARCHAR(30),
  waktu        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX percobaan_login_identitas ON percobaan_login (identitas, waktu DESC);

CREATE TABLE log_audit (
  id           BIGSERIAL PRIMARY KEY,
  aktor_jenis  VARCHAR(10) NOT NULL,
  aktor_id     BIGINT,
  sesi_id      BIGINT REFERENCES sesi_login(id),
  aksi         VARCHAR(30) NOT NULL,
  modul_id     BIGINT REFERENCES modul(id),
  entitas      VARCHAR(50),
  entitas_id   BIGINT,
  keterangan   TEXT,
  data_lama    JSONB,
  data_baru    JSONB,
  ip           VARCHAR(45),
  waktu        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX log_audit_aktor ON log_audit (aktor_jenis, aktor_id, waktu DESC);

-- log audit tidak boleh diubah atau dihapus
CREATE OR REPLACE FUNCTION log_audit_readonly() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'log_audit tidak boleh diubah atau dihapus';
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER log_audit_no_update BEFORE UPDATE OR DELETE ON log_audit
  FOR EACH ROW EXECUTE FUNCTION log_audit_readonly();

CREATE TABLE kebijakan_keamanan (
  id           BIGSERIAL PRIMARY KEY,
  kunci        VARCHAR(50) NOT NULL UNIQUE,
  nilai        VARCHAR(100) NOT NULL,
  keterangan   VARCHAR(255),
  diubah_oleh  BIGINT REFERENCES pengguna_akses(id)
);

-- penyimpanan sesi express (connect-pg-simple)
CREATE TABLE http_session (
  sid     VARCHAR NOT NULL PRIMARY KEY,
  sess    JSON NOT NULL,
  expire  TIMESTAMP(6) NOT NULL
);
CREATE INDEX http_session_expire ON http_session (expire);

COMMIT;
