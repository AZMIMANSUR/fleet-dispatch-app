// Sambungan WhatsApp: Baileys (WhatsApp Web multi-device, login dengan scan QR)
// atau mode simulasi (WA_SIMULASI=1) untuk uji coba tanpa nomor sungguhan.
// Keduanya memancarkan event yang sama:
//   'state'    -> { state, qr, me, error }
//   'incoming' -> { dari, teks, balas_ke, pesan_id }
//   'receipt'  -> { pesan_id, status: 'terkirim' | 'dibaca' | 'gagal' }
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pino from 'pino';

export const STATE = {
  MULAI: 'memulai',
  QR: 'menunggu_qr',
  SAMBUNG: 'menyambung',
  OK: 'tersambung',
  PUTUS: 'terputus'
};

// 0812-3456-789 / +62 812... / 62812... -> 62812...
export function normalisasiNomor(v, cc = '62') {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = cc + d.slice(1);
  else if (d.startsWith('8')) d = cc + d;
  return d.length >= 9 && d.length <= 15 ? d : null;
}

function teksPesan(m) {
  const msg = m.message || {};
  const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg;
  return inner.conversation
    || inner.extendedTextMessage?.text
    || inner.buttonsResponseMessage?.selectedDisplayText
    || inner.listResponseMessage?.title
    || inner.templateButtonReplyMessage?.selectedDisplayText
    || inner.imageMessage?.caption
    || '';
}

// lokasi yang dibagikan (Lokasi saat ini / Lokasi terkini)
function lokasiPesan(m) {
  const msg = m.message || {};
  const inner = msg.ephemeralMessage?.message || msg;
  const loc = inner.locationMessage || inner.liveLocationMessage;
  if (!loc || loc.degreesLatitude === undefined || loc.degreesLatitude === null) return null;
  return { lat: Number(loc.degreesLatitude), lng: Number(loc.degreesLongitude) };
}

function konteks(m) {
  const msg = m.message || {};
  const inner = msg.ephemeralMessage?.message || msg;
  return inner.extendedTextMessage?.contextInfo || inner.buttonsResponseMessage?.contextInfo || null;
}

class Base extends EventEmitter {
  constructor() {
    super();
    this.state = STATE.MULAI;
    this.qr = null;
    this.me = null;
    this.error = null;
    this.since = new Date();
  }
  setState(state, extra = {}) {
    Object.assign(this, { state, since: new Date(), ...extra });
    this.emit('state', { state, qr: this.qr, me: this.me, error: this.error });
  }
}

// ---------------------------------------------------------------- Baileys
export class BaileysWA extends Base {
  constructor({ authDir, logger, cc }) {
    super();
    this.authDir = authDir;
    this.cc = cc;
    this.log = logger || pino({ level: 'info' });
    this.sock = null;
    this.retry = 0;
    this.stopped = false;
  }

  async start() {
    const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers, fetchLatestBaileysVersion, downloadMediaMessage } = await import('baileys');
    this.downloadMediaMessage = downloadMediaMessage;
    this.DisconnectReason = DisconnectReason;
    fs.mkdirSync(this.authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    let version;
    try { ({ version } = await fetchLatestBaileysVersion()); } catch (e) { /* pakai versi bawaan library */ }
    this.setState(STATE.SAMBUNG, { error: null });
    const sock = makeWASocket({
      auth: state,
      version,
      browser: Browsers.ubuntu('Armada'),
      // Peringatan internal Baileys (mis. "failed to sync regular_low") tidak memengaruhi kirim/terima pesan,
      // jadi bawaannya hanya error yang ditampilkan. Set BAILEYS_LOG_LEVEL=warn untuk melihat semuanya.
      logger: this.log.child({ mod: 'baileys' }, { level: process.env.BAILEYS_LOG_LEVEL || 'error' }),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,   // listener tidak butuh riwayat chat lama
      printQRInTerminal: false
    });
    this.sock = sock;
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (u) => {
      if (u.qr) { this.qr = u.qr; this.setState(STATE.QR); }
      if (u.connection === 'open') {
        this.retry = 0;
        this.qr = null;
        const id = sock.user?.id || '';
        this.setState(STATE.OK, { me: id.split(':')[0].split('@')[0], error: null });
      }
      if (u.connection === 'close') {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        if (loggedOut) {
          // sesi dicabut dari HP: hapus kredensial, minta QR baru
          this.log.warn('Sesi WhatsApp dikeluarkan dari HP. Scan QR ulang.');
          fs.rmSync(this.authDir, { recursive: true, force: true });
          this.setState(STATE.PUTUS, { me: null, error: 'Perangkat dikeluarkan dari WhatsApp. Scan QR ulang.' });
        } else {
          this.setState(STATE.PUTUS, { error: u.lastDisconnect?.error?.message || 'Sambungan terputus' });
        }
        if (!this.stopped) {
          const wait = loggedOut ? 1000 : Math.min(60000, 2000 * 2 ** this.retry++);
          setTimeout(() => this.start().catch((e) => this.log.error(e, 'gagal menyambung ulang')), wait);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const m of messages) {
        if (!m.message || m.key.fromMe) continue;
        const jid = m.key.remoteJid || '';
        if (jid.endsWith('@g.us') || jid === 'status@broadcast' || jid.endsWith('@newsletter')) continue;
        const teks = teksPesan(m).trim();
        const lokasi = lokasiPesan(m);
        const media = await this.unduhFoto(m);
        if (!teks && !lokasi && !media) continue;
        const dari = await this.nomorDari(m.key);
        const ctx = konteks(m);
        this.emit('incoming', { dari, teks, lokasi, media, balas_ke: ctx?.stanzaId || null, pesan_id: m.key.id });
      }
    });

    // tanda terkirim ke HP / dibaca untuk pesan yang kita kirim
    sock.ev.on('messages.update', (updates) => {
      for (const { key, update } of updates) {
        if (!key.fromMe || update.status === undefined || update.status === null) continue;
        const st = { 0: 'gagal', 3: 'terkirim', 4: 'dibaca', 5: 'dibaca' }[update.status];
        if (st) this.emit('receipt', { pesan_id: key.id, status: st });
      }
    });
  }

  // Foto (mis. SA bertanda tangan) diunduh lalu diteruskan sebagai base64; maks. MAX_FOTO_MB
  async unduhFoto(m) {
    const msg = m.message || {};
    const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg;
    const img = inner.imageMessage || (inner.documentMessage && /^image\//.test(inner.documentMessage.mimetype || '') ? inner.documentMessage : null);
    if (!img) return null;
    const max = Number(process.env.MAX_FOTO_MB || 8) * 1024 * 1024;
    if (Number(img.fileLength || 0) > max) return { terlalu_besar: true, mime: img.mimetype };
    try {
      const buf = await this.downloadMediaMessage(m, 'buffer', {}, { logger: this.log, reuploadRequest: this.sock.updateMediaMessage });
      return { mime: img.mimetype || 'image/jpeg', nama: img.fileName || 'sa.jpg', data: buf.toString('base64') };
    } catch (e) {
      this.log.warn({ err: e.message }, 'gagal mengunduh foto');
      return null;
    }
  }

  // Nomor pengirim; WhatsApp kadang memakai LID (id samaran) sebagai pengganti nomor
  async nomorDari(key) {
    const pn = [key.remoteJidAlt, key.senderPn, key.participantAlt, key.remoteJid].find((j) => j && j.endsWith('@s.whatsapp.net'));
    if (pn) return pn.split('@')[0].split(':')[0];
    try {
      const lid = key.remoteJid;
      const mapped = lid && (await this.sock.signalRepository?.lidMapping?.getPNForLID(lid));
      if (mapped) return mapped.split('@')[0].split(':')[0];
    } catch (e) { /* abaikan */ }
    return null;
  }

  async send(to, text) {
    if (this.state !== STATE.OK) throw Object.assign(new Error('WhatsApp belum tersambung'), { status: 503 });
    const nomor = normalisasiNomor(to, this.cc);
    if (!nomor) throw Object.assign(new Error('Nomor tujuan tidak valid'), { status: 422 });
    const [hasil] = await this.sock.onWhatsApp(nomor);
    if (!hasil?.exists) throw Object.assign(new Error(`Nomor ${nomor} tidak terdaftar di WhatsApp`), { status: 422 });
    const res = await this.sock.sendMessage(hasil.jid, { text });
    return { id: res.key.id, to: nomor };
  }

  async logout() {
    try { await this.sock?.logout(); } catch (e) { /* sudah terputus */ }
    fs.rmSync(this.authDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- simulasi
export class SimulasiWA extends Base {
  constructor({ cc }) { super(); this.cc = cc; this.sent = []; }
  async start() { this.qr = 'SIMULASI-' + crypto.randomBytes(8).toString('hex'); this.setState(STATE.QR); }
  scan(nomor = '6281200000000') { this.qr = null; this.setState(STATE.OK, { me: nomor, error: null }); }
  async send(to, text) {
    if (this.state !== STATE.OK) throw Object.assign(new Error('WhatsApp belum tersambung'), { status: 503 });
    const nomor = normalisasiNomor(to, this.cc);
    if (!nomor) throw Object.assign(new Error('Nomor tujuan tidak valid'), { status: 422 });
    const id = 'SIM' + crypto.randomBytes(8).toString('hex').toUpperCase();
    this.sent.push({ id, to: nomor, text, at: new Date() });
    setTimeout(() => this.emit('receipt', { pesan_id: id, status: 'terkirim' }), 300);
    return { id, to: nomor };
  }
  baca(id) { this.emit('receipt', { pesan_id: id, status: 'dibaca' }); }
  masuk(dari, teks, balasKe, lokasi, media) { this.emit('incoming', { dari: normalisasiNomor(dari, this.cc), teks: teks || '', lokasi: lokasi || null, media: media || null, balas_ke: balasKe || null, pesan_id: 'SIMIN' + Date.now() }); }
  async logout() { this.me = null; await this.start(); }
}

export function create(opts) {
  return opts.simulasi ? new SimulasiWA(opts) : new BaileysWA({ ...opts, authDir: path.resolve(opts.authDir) });
}
