const db = require('../db');
const policy = require('../lib/policy');
const { MODULES, ACTIONS } = require('../lib/modules');

// Cache hak akses per peran (dibuang saat matriks diubah)
const permCache = new Map();
async function permsFor(peranId) {
  if (permCache.has(peranId)) return permCache.get(peranId);
  const rows = await db.many(
    `SELECT m.kode, h.lihat, h.buat, h.ubah, h.hapus, h.setujui, h.ekspor
       FROM hak_akses h JOIN modul m ON m.id = h.modul_id WHERE h.peran_id = $1`,
    [peranId]
  );
  const perms = {};
  rows.forEach((r) => {
    perms[r.kode] = {};
    ACTIONS.forEach(([, col]) => { perms[r.kode][col] = r[col]; });
  });
  permCache.set(peranId, perms);
  return perms;
}
function clearPermCache() { permCache.clear(); }

// Muat pengguna yang login + lingkup pool. Dipasang untuk semua request.
async function loadUser(req, res, next) {
  try {
    const s = req.session;
    if (!s.userId || !s.mfaOk) return next();
    const user = await db.one(
      `SELECT u.*, p.nama AS peran_nama, p.kode AS peran_kode, p.sistem AS peran_sistem
         FROM pengguna_akses u JOIN peran p ON p.id = u.peran_id WHERE u.id = $1`,
      [s.userId]
    );
    const sesi = s.sesiId ? await db.one('SELECT status, aktivitas_terakhir FROM sesi_login WHERE id = $1', [s.sesiId]) : null;
    const pol = await policy.get();
    const idleMs = pol.sesi_timeout_menit * 60000;
    const expired = sesi && Date.now() - new Date(sesi.aktivitas_terakhir).getTime() > idleMs;
    if (!user || user.status !== 'aktif' || !sesi || sesi.status !== 'aktif' || expired) {
      if (sesi && sesi.status === 'aktif') {
        await db.query("UPDATE sesi_login SET status=$2, berakhir=now() WHERE id=$1", [s.sesiId, expired ? 'kedaluwarsa' : 'dicabut']);
      }
      return s.regenerate(() => {
        if (req.method === 'GET') {
          req.session.flash = { type: 'warn', msg: expired ? 'Sesi berakhir karena tidak ada aktivitas. Silakan masuk lagi.' : 'Sesi Anda sudah tidak berlaku. Silakan masuk lagi.' };
          return res.redirect('/login');
        }
        res.status(401).send('Sesi berakhir');
      });
    }
    await db.query('UPDATE sesi_login SET aktivitas_terakhir = now() WHERE id = $1', [s.sesiId]);

    // pool yang boleh diakses
    let allowed;
    if (user.lingkup === 'semua') allowed = (await db.many('SELECT id FROM pool ORDER BY kode')).map((r) => r.id);
    else if (user.lingkup === 'branch') allowed = (await db.many('SELECT id FROM pool WHERE branch_id = $1 ORDER BY kode', [user.branch_id])).map((r) => r.id);
    else allowed = [user.pool_id];
    const active = s.poolAktif && allowed.includes(Number(s.poolAktif)) ? Number(s.poolAktif) : null;

    req.user = user;
    req.perms = await permsFor(user.peran_id);
    req.allowedPools = allowed;
    req.poolIds = active ? [active] : allowed; // pool yang sedang ditampilkan
    req.activePool = active;

    res.locals.user = user;
    res.locals.can = (mod, aksi = 'lihat') => !!(req.perms[mod] && req.perms[mod][aksi]);
    res.locals.poolOptions = await db.many(
      'SELECT p.id, p.kode, p.nama FROM pool p WHERE p.id = ANY($1) ORDER BY p.kode', [allowed]
    );
    res.locals.activePool = active;
    res.locals.nav = MODULES.filter((m) => res.locals.can(m.kode));
    next();
  } catch (e) { next(e); }
}

function requireAuth(req, res, next) {
  if (req.user) return next();
  if (req.method === 'GET') {
    req.session.returnTo = req.originalUrl;
    return res.redirect('/login');
  }
  res.status(401).send('Perlu login');
}

// can('ORDER','buat') sebagai middleware
function can(mod, aksi = 'lihat') {
  return (req, res, next) => {
    if (req.perms && req.perms[mod] && req.perms[mod][aksi]) return next();
    res.status(403).render('error', { title: 'Akses ditolak', message: `Peran Anda tidak punya hak "${aksi}" untuk modul ini.` });
  };
}

// Pastikan sebuah pool_id termasuk lingkup pengguna
function assertPool(req, poolId) {
  if (!req.allowedPools.includes(Number(poolId))) {
    const e = new Error('Data di luar lingkup pool Anda.');
    e.status = 403;
    throw e;
  }
}

module.exports = { loadUser, requireAuth, can, assertPool, clearPermCache, permsFor };
