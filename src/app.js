const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const morgan = require('morgan');

const db = require('./db');
const f = require('./lib/format');
const csrf = require('./middleware/csrf');
const { loadUser, requireAuth } = require('./middleware/auth');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({
  // referer dibutuhkan untuk kembali ke formulir saat validasi gagal
  referrerPolicy: { policy: 'same-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      frameSrc: ["'self'", 'blob:'],
      scriptSrc: ["'self'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: null
    }
  }
}));
if (process.env.NODE_ENV !== 'test') app.use(morgan('dev'));
// Versi aset dari isi CSS/JS: browser langsung memuat versi baru setelah aplikasi diperbarui
const assetVer = require('crypto').createHash('sha1')
  .update(require('fs').readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css')))
  .update(require('fs').readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js')))
  .digest('hex').slice(0, 10);
app.locals.assetVer = assetVer;
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '7d' }));
// Webhook gateway WhatsApp (tanpa sesi/CSRF; diamankan token). Dipasang sebelum parser umum
// karena bisa membawa foto SA (base64) yang lebih besar dari batas 1 MB.
app.use('/webhook', require('./routes/webhook'));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));
app.get('/healthz', async (req, res) => {
  try { await db.query('SELECT 1'); res.json({ ok: true }); } catch (e) { res.status(500).json({ ok: false }); }
});

app.use(session({
  store: new PgSession({ pool: db.pool, tableName: 'http_session' }),
  name: 'armada.sid',
  secret: process.env.APP_SECRET || 'ganti-secret-ini',
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === '1',
    maxAge: 12 * 3600 * 1000
  }
}));

app.use((req, res, next) => {
  res.locals.f = f;
  res.locals.path = req.path;
  res.locals.query = req.query;
  // Pesan flash baru diambil saat halaman benar-benar dirender, supaya request lain
  // (gambar bukti, favicon, request yang datang bersamaan) tidak ikut "memakan" pesannya
  let flashTaken = false, flashVal = null;
  Object.defineProperty(res.locals, 'flash', {
    enumerable: true, configurable: true,
    get() {
      if (!flashTaken) { flashTaken = true; flashVal = req.session.flash || null; delete req.session.flash; }
      return flashVal;
    }
  });
  res.locals.user = null;
  res.locals.can = () => false;
  res.locals.nav = [];
  res.locals.devOtp = process.env.DEV_SHOW_OTP === '1';
  req.flash = (type, msg) => { req.session.flash = { type, msg }; };
  next();
});
app.use(csrf);
app.use(loadUser);

app.use('/', require('./routes/auth'));
app.use(requireAuth);
app.use(async (req, res, next) => {
  res.locals.waStatus = null;
  const p = req.perms || {};
  const peduli = ['ALOKASI', 'DISPATCH', 'PENGGUNA'].some((m) => p[m] && p[m].lihat);
  if (req.method === 'GET' && peduli) {
    try { res.locals.waStatus = await require('./lib/whatsapp').status.get(); } catch (e) { /* abaikan */ }
  }
  next();
});
app.use((req, res, next) => {
  res.locals.sesiId = req.session.sesiId;
  if (req.session.mustChangePassword && req.method === 'GET') return res.redirect('/akun');
  next();
});
app.use('/', require('./routes/dashboard'));
app.use('/order', require('./routes/order'));
app.use('/perencanaan', require('./routes/planning'));
app.use('/alokasi', require('./routes/allocation'));
app.use('/dispatch', require('./routes/dispatch'));
app.use('/monitoring', require('./routes/monitoring'));
app.use('/tutup-trip', require('./routes/closing'));
app.use('/kpi', require('./routes/kpi'));
app.use('/servis', require('./routes/service'));
app.use('/billing', require('./routes/billing'));
app.use('/master', require('./routes/master'));
app.use('/pengaturan', require('./routes/settings'));
app.use('/trip', require('./routes/trip'));

app.use((req, res) => {
  res.status(404).render('error', { title: 'Tidak ditemukan', message: 'Halaman yang Anda cari tidak ada.' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  const message = status >= 500 && process.env.NODE_ENV === 'production'
    ? 'Terjadi kesalahan di server. Coba lagi atau hubungi admin.'
    : err.message;
  if (req.method === 'POST' && status < 500 && req.get('referer')) {
    req.flash('bad', message);
    return res.redirect(req.get('referer'));
  }
  res.status(status).render('error', { title: status === 403 ? 'Akses ditolak' : 'Terjadi kesalahan', message });
});

module.exports = app;
