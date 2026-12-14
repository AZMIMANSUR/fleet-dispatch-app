// Armada WA Listener
//  POST /send            (Bearer API_TOKEN)  {to, message} -> {id}       dipanggil Armada (WA_DRIVER=http)
//  GET  /api/status      (Bearer API_TOKEN atau login admin)              status sambungan
//  GET  /                (login admin)                                    halaman QR & status
// Pesan masuk & status baca diteruskan ke WEBHOOK_URL (Armada /webhook/whatsapp).
import './quiet.js';   // harus paling atas: sembunyikan log kunci dari libsignal
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import pino from 'pino';
import { create, STATE } from './wa.js';
import { Forwarder } from './webhook.js';

// baca file .env di folder wa-listener bila ada (npm start / node src/server.js)
try { process.loadEnvFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env')); } catch (e) { /* tidak ada .env: pakai variabel lingkungan */ }
const env = process.env;
const log = pino({ level: env.LOG_LEVEL || 'info' });
const PORT = Number(env.PORT || 3200);
const SIMULASI = env.WA_SIMULASI === '1';
const need = ['API_TOKEN', 'WEBHOOK_URL', 'WEBHOOK_TOKEN', 'ADMIN_PASSWORD'];
const missing = need.filter((k) => !env[k]);
if (missing.length) { log.fatal(`Variabel wajib belum diisi: ${missing.join(', ')}`); process.exit(1); }
if (env.API_TOKEN.length < 16 || env.WEBHOOK_TOKEN.length < 16) { log.fatal('API_TOKEN dan WEBHOOK_TOKEN minimal 16 karakter.'); process.exit(1); }
if (env.ADMIN_PASSWORD.length < 10) { log.fatal('ADMIN_PASSWORD minimal 10 karakter.'); process.exit(1); }

const wa = create({ simulasi: SIMULASI, authDir: env.AUTH_DIR || './data/auth', cc: env.KODE_NEGARA || '62', logger: log });
const fwd = new Forwarder({ url: env.WEBHOOK_URL, token: env.WEBHOOK_TOKEN, log });

// ---- catatan aktivitas (untuk halaman status) ----
const events = [];
const stats = { terkirim: 0, gagal_kirim: 0, masuk: 0, sejak: new Date() };
function note(jenis, teks) {
  events.unshift({ at: new Date(), jenis, teks });
  events.length = Math.min(events.length, 50);
}
wa.on('state', (s) => { note('status', s.state + (s.error ? ` · ${s.error}` : '') + (s.me ? ` · ${s.me}` : '')); log.info({ state: s.state, me: s.me }, 'status WhatsApp'); });
wa.on('incoming', (m) => {
  stats.masuk++;
  const tag = m.lokasi ? `[lokasi ${m.lokasi.lat.toFixed(5)}, ${m.lokasi.lng.toFixed(5)}] ` : m.media ? (m.media.terlalu_besar ? '[foto terlalu besar] ' : `[foto ${Math.round(m.media.data.length * 0.75 / 1024)} KB] `) : '';
  note('masuk', `${m.dari || '(nomor tersembunyi)'}: ${tag}${m.teks.slice(0, 80)}`);
  if (m.media && m.media.terlalu_besar) {
    // beri tahu pengirim langsung; foto tidak diteruskan
    if (m.dari) kirim(m.dari, 'Foto terlalu besar. Kirim ulang foto SA dengan kualitas standar (bukan sebagai dokumen/HD).').catch(() => {});
    return;
  }
  fwd.push({ dari: m.dari, balasan: m.teks || null, lokasi: m.lokasi || null, media: m.media || null, balas_ke: m.balas_ke, pesan_id_masuk: m.pesan_id });
});
wa.on('receipt', (r) => fwd.push({ pesan_id: r.pesan_id, status: r.status }));

// ---- antrean kirim: jeda antarpesan supaya tidak terlihat seperti spam ----
const JEDA_MS = Number(env.JEDA_KIRIM_MS || 1500);
let antre = Promise.resolve();
function kirim(to, text) {
  const job = antre.then(async () => {
    try { return await wa.send(to, text); } finally { await new Promise((r) => setTimeout(r, JEDA_MS)); }
  });
  antre = job.catch(() => {});
  return job;
}

// ---- auth ----
function safeEq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const bearerOk = (req) => safeEq((req.get('authorization') || '').replace(/^Bearer\s+/i, ''), env.API_TOKEN);
function adminOk(req) {
  const m = (req.get('authorization') || '').match(/^Basic\s+(.+)$/i);
  if (!m) return false;
  const [u, ...p] = Buffer.from(m[1], 'base64').toString().split(':');
  return safeEq(u, env.ADMIN_USER || 'admin') && safeEq(p.join(':'), env.ADMIN_PASSWORD);
}
const requireAdmin = (req, res, next) => adminOk(req) ? next()
  : res.set('WWW-Authenticate', 'Basic realm="Armada WA Listener", charset="UTF-8"').status(401).send('Login diperlukan');
const requireApi = (req, res, next) => bearerOk(req) ? next() : res.status(401).json({ error: 'Token tidak valid' });

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'"
  });
  next();
});
app.use((req, res, next) => express.json({ limit: req.path === '/api/simulasi/masuk' ? '12mb' : '64kb' })(req, res, next));

// dipanggil Armada
app.post('/send', requireApi, async (req, res) => {
  const { to, message } = req.body || {};
  if (!to || !message || typeof message !== 'string') return res.status(400).json({ error: 'Isi "to" dan "message".' });
  if (message.length > 4000) return res.status(400).json({ error: 'Pesan terlalu panjang (maks. 4000 karakter).' });
  try {
    const r = await kirim(to, message);
    stats.terkirim++;
    note('kirim', `${r.to} · ${message.split('\n')[0].slice(0, 60)}`);
    res.json({ id: r.id });
  } catch (e) {
    stats.gagal_kirim++;
    note('gagal', `${to} · ${e.message}`);
    log.warn({ to, err: e.message }, 'gagal kirim');
    res.status(e.status || 502).json({ error: e.message });
  }
});

async function statusJson() {
  return {
    state: wa.state,
    tersambung: wa.state === STATE.OK,
    nomor: wa.me,
    sejak: wa.since,
    error: wa.error,
    qr: wa.state === STATE.QR && wa.qr ? await QRCode.toDataURL(wa.qr, { margin: 1, width: 280 }) : null,
    simulasi: SIMULASI,
    statistik: stats,
    webhook: fwd.info(),
    aktivitas: events.slice(0, 20)
  };
}
app.get('/api/status', (req, res, next) => (bearerOk(req) || adminOk(req) ? next() : requireAdmin(req, res, next)), async (req, res) => {
  const s = await statusJson();
  if (!adminOk(req)) { delete s.qr; delete s.aktivitas; }   // Armada cukup tahu status
  res.json(s);
});

// halaman admin
const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
app.get('/', requireAdmin, (req, res) => res.sendFile(path.join(pub, 'index.html')));
app.use('/static', requireAdmin, express.static(pub));
app.post('/api/logout', requireAdmin, async (req, res) => {
  note('status', 'Keluar dari WhatsApp (ganti nomor) oleh admin');
  await wa.logout();
  res.json({ ok: true });
});
app.post('/api/uji', requireAdmin, async (req, res) => {
  try {
    const r = await kirim(req.body?.to, req.body?.message || 'Pesan uji dari Armada WA Listener.');
    stats.terkirim++; note('kirim', `${r.to} · pesan uji`);
    res.json({ ok: true, id: r.id });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

// alat bantu mode simulasi (tidak aktif di mode sungguhan)
if (SIMULASI) {
  log.warn('MODE SIMULASI aktif: tidak tersambung ke WhatsApp sungguhan.');
  app.post('/api/simulasi/scan', requireAdmin, (req, res) => { wa.scan(req.body?.nomor); res.json({ ok: true }); });
  app.post('/api/simulasi/masuk', requireAdmin, (req, res) => {
    const b = req.body || {};
    const lokasi = b.lat !== undefined && b.lng !== undefined ? { lat: Number(b.lat), lng: Number(b.lng) } : null;
    const media = b.foto_base64 ? { mime: b.foto_mime || 'image/jpeg', nama: 'sa.jpg', data: b.foto_base64 } : null;
    wa.masuk(b.dari, lokasi || media ? (b.teks || '') : (b.teks || 'SIAP'), b.balas_ke, lokasi, media);
    res.json({ ok: true });
  });
  app.post('/api/simulasi/dibaca', requireAdmin, (req, res) => { wa.baca(req.body?.pesan_id); res.json({ ok: true }); });
  app.get('/api/simulasi/terkirim', requireAdmin, (req, res) => res.json(wa.sent.slice(-20)));
}

app.get('/healthz', (req, res) => res.json({ ok: true, state: wa.state }));

app.listen(PORT, () => log.info(`WA Listener di http://localhost:${PORT} ${SIMULASI ? '(simulasi)' : ''}`));
wa.start().catch((e) => { log.error(e, 'gagal memulai WhatsApp'); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { wa.stopped = true; process.exit(0); });
