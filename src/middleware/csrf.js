const crypto = require('crypto');

// Token CSRF per sesi; semua POST wajib membawa _csrf (field form) atau header x-csrf-token.
function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('base64url');
  res.locals.csrf = req.session.csrf;
  if (req.method !== 'POST') return next();
  // Formulir unggah (multipart) belum di-parse di tahap ini, jadi token ikut di query string action-nya
  const sent = (req.body && req.body._csrf) || req.get('x-csrf-token') ||
    (req.is('multipart/form-data') ? req.query._csrf : null);
  if (typeof sent === 'string' && sent.length === req.session.csrf.length &&
      crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(req.session.csrf))) return next();
  res.status(403).render('error', { title: 'Permintaan ditolak', message: 'Token keamanan formulir tidak valid. Muat ulang halaman lalu coba lagi.' });
}

module.exports = csrf;
