// Pengiriman WhatsApp lewat gateway.
// WA_DRIVER=log  -> tidak mengirim, hanya mencatat ke console (pengembangan)
// WA_DRIVER=http -> POST JSON {to, message} ke WA_API_URL dengan header Authorization: Bearer WA_API_TOKEN
//                   Gateway diharapkan membalas JSON {id: "<pesan_id>"}.
//                   Cocok langsung dengan WA Listener bawaan (folder wa-listener/).
// Status terkirim/dibaca/balasan dikirim balik oleh gateway ke POST /webhook/whatsapp.

const driver = () => process.env.WA_DRIVER || 'log';

async function send(to, message) {
  if (driver() === 'http') {
    let res;
    try {
      res = await fetch(process.env.WA_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (process.env.WA_API_TOKEN || '') },
        body: JSON.stringify({ to, message }),
        signal: AbortSignal.timeout(Number(process.env.WA_TIMEOUT_MS || 20000))
      });
    } catch (e) {
      throw new Error('Layanan WhatsApp tidak bisa dihubungi');
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Gateway WhatsApp membalas ' + res.status);
    status.invalidate();
    return { id: body.id || null };
  }
  console.log(`[whatsapp:log] ke ${to}\n${message}\n`);
  return { id: 'log-' + Date.now() };
}

// Status sambungan gateway (untuk peringatan di aplikasi). Butuh WA_STATUS_URL; hasil disimpan 30 detik.
const status = {
  cache: null,
  at: 0,
  invalidate() { this.at = 0; },
  async get() {
    const url = process.env.WA_STATUS_URL;
    if (driver() !== 'http' || !url) return null;
    if (Date.now() - this.at < 30000) return this.cache;
    this.at = Date.now();
    try {
      const res = await fetch(url, { headers: { Authorization: 'Bearer ' + (process.env.WA_API_TOKEN || '') }, signal: AbortSignal.timeout(2500) });
      if (res.status === 401) {
        this.cache = { tersambung: false, state: 'token_salah', error: 'WA_API_TOKEN di Armada tidak sama dengan API_TOKEN di WA Listener' };
      } else {
        const j = await res.json().catch(() => null);
        this.cache = j ? { tersambung: !!j.tersambung, state: j.state, nomor: j.nomor, error: j.error }
          : { tersambung: false, state: 'tidak_dikenal', error: 'WA_STATUS_URL tidak menunjuk ke WA Listener (' + res.status + ')' };
      }
    } catch (e) {
      this.cache = { tersambung: false, state: 'tidak_menjawab', error: 'WA Listener tidak menjawab di ' + url };
    }
    return this.cache;
  }
};

module.exports = { send, status, driver };
