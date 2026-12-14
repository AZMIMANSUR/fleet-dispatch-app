// Meneruskan event ke webhook Armada, dengan antrean dan ulang otomatis bila Armada sedang mati.
export class Forwarder {
  constructor({ url, token, log, maxAntrean = 1000 }) {
    this.url = url;
    this.token = token;
    this.log = log;
    this.max = maxAntrean;
    this.q = [];
    this.busy = false;
    this.ok = 0;
    this.gagal = 0;
    this.lastError = null;
  }

  push(payload) {
    if (this.q.length >= this.max) { this.q.shift(); this.gagal++; }
    this.q.push({ payload, tries: 0, next: 0 });
    this.drain();
  }

  info() {
    return { url: this.url, antrean: this.q.length, terkirim: this.ok, gagal: this.gagal, error_terakhir: this.lastError };
  }

  async drain() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.q.length) {
        const job = this.q[0];
        const wait = job.next - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        try {
          const res = await fetch(this.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.token },
            body: JSON.stringify(job.payload),
            signal: AbortSignal.timeout(10000)
          });
          if (res.status === 401) throw Object.assign(new Error('Webhook menolak token (401). Samakan WEBHOOK_TOKEN dengan WA_WEBHOOK_TOKEN di Armada.'), { fatal: true });
          if (!res.ok) throw new Error('Webhook membalas ' + res.status);
          this.q.shift(); this.ok++; this.lastError = null;
        } catch (e) {
          job.tries++;
          this.lastError = e.message;
          if (e.fatal || job.tries >= 8) {
            this.log.error({ payload: job.payload, err: e.message }, 'event dibuang setelah gagal diteruskan');
            this.q.shift(); this.gagal++;
          } else {
            job.next = Date.now() + Math.min(60000, 1000 * 2 ** job.tries);
            this.log.warn({ err: e.message, coba: job.tries }, 'webhook gagal, dicoba lagi');
          }
        }
      }
    } finally { this.busy = false; }
  }
}
