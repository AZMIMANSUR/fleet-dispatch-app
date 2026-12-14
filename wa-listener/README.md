# Armada WA Listener

Penghubung WhatsApp untuk Armada memakai **scan QR** (WhatsApp Web multi-device, library [Baileys](https://github.com/WhiskeySockets/Baileys)).

- **Kirim:** Armada memanggil `POST /send` → pesan penugasan, revisi, dan OTP terkirim dari nomor operasional.
- **Dengar:** balasan pengemudi ("SIAP", "ok", "ya") dan tanda dibaca diteruskan ke `POST /webhook/whatsapp` di Armada → status di halaman trip berubah otomatis.

> Cara ini **tidak resmi**. WhatsApp dapat memblokir nomor yang terdeteksi sebagai bot. Pakai nomor khusus operasional (sebaiknya WhatsApp Business), minta pengemudi menyimpan nomor itu dan chat duluan sekali, dan jangan dipakai untuk broadcast. Untuk volume besar gunakan WhatsApp Cloud API resmi.

## Menjalankan

### Dengan Docker Compose (bersama Armada)

1. Di file `.env` folder Armada, isi:
   ```
   WA_DRIVER=http
   WA_API_TOKEN=<acak, min. 16 karakter>
   WA_WEBHOOK_TOKEN=<acak lain, min. 16 karakter>
   WA_ADMIN_PASSWORD=<kata sandi halaman QR, min. 10 karakter>
   ```
   Buat token acak dengan `openssl rand -hex 24`.
2. `docker compose --profile wa up -d --build`
3. Buka halaman QR di `http://localhost:3200` **dari server itu sendiri** (port hanya dibuka untuk 127.0.0.1). Dari laptop, pakai SSH tunnel: `ssh -L 3200:localhost:3200 user@server`, lalu buka `http://localhost:3200`. Login: `admin` / `WA_ADMIN_PASSWORD`.
4. Scan QR dari HP: WhatsApp → **Perangkat tertaut** → **Tautkan perangkat**.
5. Coba **Kirim pesan uji** di halaman itu, lalu alokasikan trip di Armada.

### Tanpa Docker

```bash
cd wa-listener
npm ci
cp .env.example .env      # isi API_TOKEN, WEBHOOK_URL, WEBHOOK_TOKEN, ADMIN_PASSWORD
npm start                 # file .env di folder ini dibaca otomatis
```
Di `.env` Armada: `WA_DRIVER=http`, `WA_API_URL=http://localhost:3200/send`, `WA_STATUS_URL=http://localhost:3200/api/status`, `WA_API_TOKEN` = `API_TOKEN`, `WA_WEBHOOK_TOKEN` = `WEBHOOK_TOKEN`. Restart Armada.

## Pengaturan

| Variabel | Keterangan |
|---|---|
| `API_TOKEN` | Token yang dipakai Armada untuk `POST /send` dan `GET /api/status` (= `WA_API_TOKEN` di Armada) |
| `WEBHOOK_URL` | Webhook Armada, mis. `http://app:3000/webhook/whatsapp` |
| `WEBHOOK_TOKEN` | Token ke webhook Armada (= `WA_WEBHOOK_TOKEN` di Armada) |
| `ADMIN_USER` / `ADMIN_PASSWORD` | Login halaman QR |
| `AUTH_DIR` | Folder sesi WhatsApp hasil scan QR. **Rahasia**: siapa pun yang memegangnya bisa memakai nomor ini |
| `JEDA_KIRIM_MS` | Jeda antarpesan, bawaan 1500 ms |
| `KODE_NEGARA` | Untuk nomor berawalan 0, bawaan 62 |
| `WA_SIMULASI` | `1` = uji coba tanpa WhatsApp sungguhan (ada tombol "Simulasi scan QR" dan "Simulasi balasan masuk") |

## API

| Endpoint | Auth | Keterangan |
|---|---|---|
| `POST /send` `{to, message}` | Bearer `API_TOKEN` | Balas `{id}`. 503 bila belum tersambung, 422 bila nomor tidak terdaftar di WhatsApp |
| `GET /api/status` | Bearer `API_TOKEN` | `{tersambung, state, nomor, error, …}` — dipakai Armada untuk peringatan "WhatsApp terputus" |
| `GET /` | Basic (admin) | Halaman QR, status, kirim uji, keluar/ganti nomor, log aktivitas |
| `GET /healthz` | – | Health check |

Event yang diteruskan ke webhook Armada:
- status pesan: `{ "pesan_id": "...", "status": "terkirim" | "dibaca" | "gagal" }`
- pesan masuk: `{ "dari": "62812...", "balasan": "SIAP" | "TIBA" | "TIBA 2", "balas_ke": "<pesan_id yang dikutip>" }`
- foto (mis. SA bertanda tangan): `{ "dari": "62812...", "balasan": "<caption>", "media": { "mime": "image/jpeg", "data": "<base64>" } }` — maks. `MAX_FOTO_MB` (bawaan 8 MB)
- lokasi dibagikan pengemudi: `{ "dari": "62812...", "lokasi": { "lat": -6.24, "lng": 107.01 } }` → Armada mencatat tiba di drop terdekat

Bila Armada sedang mati, event disimpan di antrean memori dan dikirim ulang (maks. 8 kali, jeda bertambah hingga 1 menit).

## Bila terputus

- **Jaringan putus / WhatsApp restart:** listener menyambung ulang otomatis.
- **Perangkat dikeluarkan dari HP** (atau HP tidak online lebih dari ±14 hari): sesi dihapus dan QR baru muncul; scan ulang.
- Selama terputus, Armada menampilkan peringatan merah untuk pengguna Alokasi/Dispatch/Pengguna, pesan penugasan tercatat **gagal** (bisa dikirim ulang dari halaman trip), dan kode OTP login tidak terkirim. Aktifkan aplikasi authenticator (TOTP) untuk minimal satu admin supaya tetap bisa masuk.
