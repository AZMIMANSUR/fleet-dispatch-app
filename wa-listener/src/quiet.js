// Library enkripsi WhatsApp (libsignal) mencetak isi sesi, termasuk kunci privat, langsung ke console
// ("Closing session: SessionEntry {...}"). Pesan itu tidak berguna untuk operasional dan tidak boleh
// masuk log, jadi diganti satu baris ringkas tanpa isi kunci.
const POLA = /^(Closing session|Opening session|Removing old closed session|Session already (closed|open)|Closing open session|Migrating session|Decrypted message with closed session|Failed to decrypt message|Session error|V1 session storage)/;
const VERBOSE = process.env.BAILEYS_LOG_LEVEL === 'debug';

for (const lvl of ['log', 'info', 'warn', 'error', 'debug']) {
  const asli = console[lvl].bind(console);
  console[lvl] = (...args) => {
    const first = typeof args[0] === 'string' ? args[0] : '';
    if (POLA.test(first)) {
      if (VERBOSE) asli(`[signal] ${first.replace(/:?\s*$/, '')}`);
      return;
    }
    asli(...args);
  };
}
