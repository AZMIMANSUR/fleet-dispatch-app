-- Migrasi tambahan; aman dijalankan berulang (dipanggil oleh db/migrate.js)
ALTER TABLE uang_jalan ADD COLUMN IF NOT EXISTS selisih_arah VARCHAR(30);
ALTER TABLE uang_jalan ADD COLUMN IF NOT EXISTS selisih_metode VARCHAR(10);
ALTER TABLE uang_jalan ADD COLUMN IF NOT EXISTS selisih_selesai_at TIMESTAMPTZ;
ALTER TABLE uang_jalan ADD COLUMN IF NOT EXISTS selisih_selesai_oleh BIGINT REFERENCES pengguna_akses(id);
ALTER TABLE uang_jalan ADD COLUMN IF NOT EXISTS selisih_catatan VARCHAR(255);
ALTER TABLE uang_jalan ALTER COLUMN status TYPE VARCHAR(30);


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

-- Tiba di drop: sumber pencatatan (manual di aplikasi / balasan WA "TIBA" / lokasi WA) dan titik lokasinya
ALTER TABLE trip_stop ADD COLUMN IF NOT EXISTS tiba_via VARCHAR(10);
ALTER TABLE trip_stop ADD COLUMN IF NOT EXISTS tiba_lat NUMERIC(10,7);
ALTER TABLE trip_stop ADD COLUMN IF NOT EXISTS tiba_lng NUMERIC(10,7);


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
