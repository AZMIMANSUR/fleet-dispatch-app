const express = require('express');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const otplib = require('otplib');
const db = require('../db');
const policy = require('../lib/policy');
const audit = require('../lib/audit');
const wa = require('../lib/whatsapp');
const sec = require('../lib/security');
const { h, fail, str } = require('../lib/http');

const router = express.Router();
const DEVICE_COOKIE = 'armada.dev';

const loginLimiter = rateLimit({ windowMs: 15 * 60000, limit: 30, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).render('auth/login', { title: 'Masuk', email: req.body.email || '', error: 'Terlalu banyak percobaan dari jaringan ini. Coba lagi 15 menit lagi.' }) });

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((c) => {
    const i = c.indexOf('=');
    if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
  });
  return out;
}

async function recordAttempt(req, identitas, user, berhasil, alasan) {
  await db.query(
    `INSERT INTO percobaan_login (identitas, aktor_jenis, aktor_id, ip, user_agent, berhasil, alasan)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [identitas.slice(0, 150), user ? 'pengguna' : null, user ? user.id : null, req.ip, (req.get('user-agent') || '').slice(0, 255), berhasil, alasan]
  );
}

async function sendWhatsappOtp(req, user, factor) {
  const pol = await policy.get();
  const code = sec.otpCode();
  await db.query(
    `INSERT INTO otp_kode (aktor_jenis, aktor_id, tujuan, keperluan, kode_hash, kedaluwarsa)
     VALUES ('pengguna',$1,$2,'2fa',$3, now() + ($4 || ' minutes')::interval)`,
    [user.id, factor.tujuan, sec.sha256(code), String(pol.otp_berlaku_menit)]
  );
  try {
    await wa.send(factor.tujuan, `Kode masuk Armada: ${code}. Berlaku ${pol.otp_berlaku_menit} menit. Jangan berikan kode ini kepada siapa pun.`);
  } catch (e) {
    console.error('[otp] gagal kirim WhatsApp:', e.message);
    req.session.otpSendError = 'Kode belum bisa dikirim karena layanan WhatsApp sedang terputus. Coba "Kirim ulang" beberapa saat lagi, atau hubungi admin.';
  }
  if (process.env.DEV_SHOW_OTP === '1') req.session.devOtpCode = code;
}

async function completeLogin(req, res, user) {
  const returnTo = req.session.returnTo;
  await new Promise((ok, ko) => req.session.regenerate((e) => (e ? ko(e) : ok())));
  const token = sec.randomToken();
  const sesi = await db.one(
    `INSERT INTO sesi_login (aktor_jenis, aktor_id, token_hash, ip, user_agent) VALUES ('pengguna',$1,$2,$3,$4) RETURNING id`,
    [user.id, sec.sha256(token), req.ip, (req.get('user-agent') || '').slice(0, 255)]
  );
  req.session.userId = user.id;
  req.session.mfaOk = true;
  req.session.sesiId = sesi.id;
  await db.query("UPDATE pengguna_akses SET gagal_login = 0, terkunci_sampai = NULL, login_terakhir = now() WHERE id = $1", [user.id]);
  req.user = user;
  await audit.log(req, { aksi: 'login', entitas: 'pengguna_akses', entitasId: user.id, keterangan: 'Masuk dari ' + req.ip });

  const pol = await policy.get();
  const pwdAge = user.password_diganti ? (Date.now() - new Date(user.password_diganti).getTime()) / 86400000 : 9999;
  if (pol.password_kedaluwarsa_hari > 0 && pwdAge > pol.password_kedaluwarsa_hari) {
    req.session.mustChangePassword = true;
    req.flash('warn', `Kata sandi Anda sudah lebih dari ${pol.password_kedaluwarsa_hari} hari. Ganti sekarang.`);
    return res.redirect('/akun');
  }
  const poolCount = user.lingkup === 'pool' ? 1 : 2;
  req.session.returnTo = returnTo;
  if (poolCount > 1) return res.redirect('/login/pool');
  res.redirect(returnTo || '/');
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('auth/login', { title: 'Masuk', email: '', error: null });
});

router.post('/login', loginLimiter, h(async (req, res) => {
  const email = (str(req.body.email) || '').toLowerCase();
  const password = req.body.password || '';
  const pol = await policy.get();
  const render = (error) => res.status(401).render('auth/login', { title: 'Masuk', email, error });

  const user = await db.one('SELECT * FROM pengguna_akses WHERE lower(email) = $1', [email]);
  if (!user) {
    await recordAttempt(req, email || '-', null, false, 'akun_tidak_dikenal');
    return render('Email atau kata sandi salah.');
  }
  if (user.terkunci_sampai && new Date(user.terkunci_sampai) > new Date()) {
    await recordAttempt(req, email, user, false, 'akun_terkunci');
    return render(`Akun terkunci sampai pukul ${new Date(user.terkunci_sampai).toTimeString().slice(0, 5)}. Hubungi admin untuk membuka lebih cepat.`);
  }
  if (user.status === 'terkunci' && user.terkunci_sampai && new Date(user.terkunci_sampai) <= new Date()) {
    await db.query("UPDATE pengguna_akses SET status='aktif', gagal_login=0, terkunci_sampai=NULL WHERE id=$1", [user.id]);
    user.status = 'aktif';
  }
  if (user.status !== 'aktif') {
    await recordAttempt(req, email, user, false, 'akun_' + user.status);
    return render(user.status === 'diundang' ? 'Akun belum diaktifkan. Buka tautan undangan di email Anda.' : 'Akun tidak aktif. Hubungi admin.');
  }
  if (!(await sec.checkPassword(password, user.password_hash))) {
    const gagal = user.gagal_login + 1;
    if (gagal >= pol.gagal_login_maks) {
      await db.query(
        "UPDATE pengguna_akses SET gagal_login=$2, status='terkunci', terkunci_sampai = now() + ($3 || ' minutes')::interval WHERE id=$1",
        [user.id, gagal, String(pol.kunci_menit)]
      );
      await recordAttempt(req, email, user, false, 'password_salah');
      await audit.log(null, { aksi: 'kunci_akun', entitas: 'pengguna_akses', entitasId: user.id, keterangan: `${gagal} kali salah kata sandi dari ${req.ip}` });
      return render(`Kata sandi salah ${gagal} kali. Akun dikunci ${pol.kunci_menit} menit.`);
    }
    await db.query('UPDATE pengguna_akses SET gagal_login=$2 WHERE id=$1', [user.id, gagal]);
    await recordAttempt(req, email, user, false, 'password_salah');
    return render(`Email atau kata sandi salah. Sisa ${pol.gagal_login_maks - gagal} percobaan sebelum akun dikunci.`);
  }

  await recordAttempt(req, email, user, true, null);

  // perangkat dipercaya -> lewati 2FA
  const devToken = parseCookies(req)[DEVICE_COOKIE];
  if (devToken) {
    const dev = await db.one(
      `SELECT id FROM perangkat_dipercaya WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND perangkat_hash=$2
         AND status='aktif' AND (berlaku_sampai IS NULL OR berlaku_sampai > now())`,
      [user.id, sec.sha256(devToken)]
    );
    if (dev) return completeLogin(req, res, user);
  }

  const factor = await db.one("SELECT * FROM mfa_faktor WHERE pengguna_id=$1 AND status='aktif' ORDER BY utama DESC, id DESC LIMIT 1", [user.id]);
  if (!factor) {
    if (pol.mfa_wajib) {
      return render('Akun ini belum punya metode verifikasi dua langkah. Minta admin mendaftarkan nomor WhatsApp Anda.');
    }
    return completeLogin(req, res, user);
  }
  req.session.pendingUserId = user.id;
  req.session.pendingFactor = factor.id;
  if (factor.jenis === 'whatsapp') await sendWhatsappOtp(req, user, factor);
  res.redirect('/login/2fa');
}));

router.get('/login/2fa', h(async (req, res) => {
  if (!req.session.pendingUserId) return res.redirect('/login');
  const factor = await db.one('SELECT * FROM mfa_faktor WHERE id=$1', [req.session.pendingFactor]);
  res.render('auth/twofa', {
    title: 'Verifikasi dua langkah', factor, phone: sec.maskPhone(factor.tujuan), ingatHari: (await policy.get()).ingat_perangkat_hari,
    devCode: req.session.devOtpCode || null, error: req.session.otpSendError || null
  });
  delete req.session.otpSendError;
}));

router.post('/login/2fa', h(async (req, res) => {
  const userId = req.session.pendingUserId;
  if (!userId) return res.redirect('/login');
  const factor = await db.one('SELECT * FROM mfa_faktor WHERE id=$1', [req.session.pendingFactor]);
  const user = await db.one('SELECT * FROM pengguna_akses WHERE id=$1', [userId]);
  const code = String(req.body.kode || '').replace(/\D/g, '');
  const pol = await policy.get();
  const again = (error) => res.status(401).render('auth/twofa', { title: 'Verifikasi dua langkah', factor, phone: sec.maskPhone(factor.tujuan), ingatHari: pol.ingat_perangkat_hari, devCode: req.session.devOtpCode || null, error });

  let ok = false;
  if (factor.jenis === 'totp') {
    ok = otplib.verifySync({ secret: sec.decrypt(factor.secret_enkripsi), token: code, epochTolerance: 30 }).valid;
  } else {
    const otp = await db.one(
      `SELECT * FROM otp_kode WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND keperluan='2fa' AND dipakai IS NULL
         ORDER BY id DESC LIMIT 1`, [userId]);
    if (!otp || new Date(otp.kedaluwarsa) < new Date()) return again('Kode sudah kedaluwarsa. Kirim ulang kode.');
    if (otp.percobaan >= 5) return again('Terlalu banyak kode salah. Kirim ulang kode.');
    ok = otp.kode_hash === sec.sha256(code);
    await db.query(ok ? 'UPDATE otp_kode SET dipakai=now() WHERE id=$1' : 'UPDATE otp_kode SET percobaan=percobaan+1 WHERE id=$1', [otp.id]);
  }
  if (!ok) {
    await recordAttempt(req, user.email, user, false, 'otp_salah');
    return again('Kode salah.');
  }
  if (req.body.ingat === '1' && pol.ingat_perangkat_hari > 0) {
    const token = sec.randomToken();
    await db.query(
      `INSERT INTO perangkat_dipercaya (aktor_jenis, aktor_id, perangkat_hash, nama_perangkat, berlaku_sampai)
       VALUES ('pengguna',$1,$2,$3, now() + ($4 || ' days')::interval)`,
      [user.id, sec.sha256(token), (req.get('user-agent') || '').slice(0, 100), String(pol.ingat_perangkat_hari)]
    );
    res.cookie(DEVICE_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === '1', maxAge: pol.ingat_perangkat_hari * 86400000 });
  }
  await completeLogin(req, res, user);
}));

router.post('/login/2fa/kirim-ulang', h(async (req, res) => {
  const userId = req.session.pendingUserId;
  if (!userId) return res.redirect('/login');
  const factor = await db.one('SELECT * FROM mfa_faktor WHERE id=$1', [req.session.pendingFactor]);
  const user = await db.one('SELECT * FROM pengguna_akses WHERE id=$1', [userId]);
  if (factor.jenis === 'whatsapp') await sendWhatsappOtp(req, user, factor);
  req.flash('info', 'Kode baru sudah dikirim ke WhatsApp.');
  res.redirect('/login/2fa');
}));

router.get('/login/pool', h(async (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.render('auth/pool', { title: 'Pilih lingkup kerja' });
}));

// ganti pool aktif (dari halaman login atau pemilih di atas)
router.post('/pool', h(async (req, res) => {
  if (!req.user) return res.redirect('/login');
  const v = req.body.pool;
  req.session.poolAktif = v && v !== 'semua' && req.allowedPools.includes(Number(v)) ? Number(v) : null;
  const back = req.body.next || req.session.returnTo || '/';
  delete req.session.returnTo;
  res.redirect(back.startsWith('/') ? back : '/');
}));

router.post('/logout', h(async (req, res) => {
  if (req.session.sesiId) await db.query("UPDATE sesi_login SET status='keluar', berakhir=now() WHERE id=$1", [req.session.sesiId]);
  if (req.user) await audit.log(req, { aksi: 'logout', entitas: 'pengguna_akses', entitasId: req.user.id });
  req.session.destroy(() => res.redirect('/login'));
}));

// ---------- aktivasi undangan & reset kata sandi (tautan dari admin) ----------
async function findToken(token, jenis) {
  return db.one(
    `SELECT t.*, u.nama, u.email FROM token_akun t JOIN pengguna_akses u ON u.id=t.pengguna_id
      WHERE t.token_hash=$1 AND t.jenis=$2 AND t.dipakai IS NULL AND t.kedaluwarsa > now()`, [sec.sha256(token), jenis]);
}
for (const [path, jenis, judul] of [['aktivasi', 'undangan', 'Aktivasi akun'], ['reset', 'reset_password', 'Atur ulang kata sandi']]) {
  router.get(`/${path}/:token`, h(async (req, res) => {
    const tk = await findToken(req.params.token, jenis);
    res.render('auth/setpassword', { title: judul, tk, error: tk ? null : 'Tautan tidak valid atau sudah kedaluwarsa. Minta admin membuat tautan baru.', pol: await policy.get(), action: req.originalUrl });
  }));
  router.post(`/${path}/:token`, h(async (req, res) => {
    const tk = await findToken(req.params.token, jenis);
    const pol = await policy.get();
    const again = (error) => res.status(400).render('auth/setpassword', { title: judul, tk, error, pol, action: req.originalUrl });
    if (!tk) return again('Tautan tidak valid atau sudah kedaluwarsa.');
    if (req.body.baru !== req.body.ulang) return again('Ulangi kata sandi tidak sama.');
    const problem = sec.passwordProblem(req.body.baru, pol.password_min_panjang);
    if (problem) return again(problem);
    const history = await db.many('SELECT password_hash FROM riwayat_password WHERE pengguna_id=$1 ORDER BY dibuat DESC LIMIT $2', [tk.pengguna_id, pol.riwayat_password_jumlah]);
    for (const r of history) if (await sec.checkPassword(req.body.baru, r.password_hash)) return again('Kata sandi tidak boleh sama dengan kata sandi lama.');
    const hash = await sec.hashPassword(req.body.baru);
    await db.tx(async (t) => {
      await t.query(`UPDATE pengguna_akses SET password_hash=$2, password_diganti=CURRENT_DATE, gagal_login=0, terkunci_sampai=NULL,
          status=CASE WHEN status IN ('diundang','terkunci') THEN 'aktif' ELSE status END WHERE id=$1`, [tk.pengguna_id, hash]);
      await t.query('INSERT INTO riwayat_password (pengguna_id, password_hash) VALUES ($1,$2)', [tk.pengguna_id, hash]);
      await t.query('UPDATE token_akun SET dipakai=now() WHERE id=$1', [tk.id]);
      await t.query("UPDATE sesi_login SET status='dicabut', berakhir=now() WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND status='aktif'", [tk.pengguna_id]);
    });
    await audit.log(null, { aksi: jenis === 'undangan' ? 'aktivasi_akun' : 'reset_password', entitas: 'pengguna_akses', entitasId: tk.pengguna_id, keterangan: tk.email });
    req.flash('ok', 'Kata sandi disimpan. Silakan masuk.');
    res.redirect('/login');
  }));
}

// ---------- akun saya ----------
router.get('/akun', h(async (req, res) => {
  if (!req.user) return res.redirect('/login');
  const factors = await db.many("SELECT * FROM mfa_faktor WHERE pengguna_id=$1 AND status='aktif' ORDER BY utama DESC", [req.user.id]);
  const sesi = await db.many("SELECT * FROM sesi_login WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND status='aktif' ORDER BY aktivitas_terakhir DESC", [req.user.id]);
  let totp = null;
  if (req.session.totpSetup) {
    const uri = otplib.generateURI({ secret: req.session.totpSetup, label: req.user.email, issuer: 'Armada' });
    totp = { secret: req.session.totpSetup, qr: await QRCode.toDataURL(uri) };
  }
  res.render('auth/akun', { title: 'Akun saya', factors, sesi, totp, pol: await policy.get(), mustChange: !!req.session.mustChangePassword, currentSesi: req.session.sesiId });
}));

router.post('/akun/password', h(async (req, res) => {
  if (!req.user) return res.redirect('/login');
  const pol = await policy.get();
  const { lama, baru, ulang } = req.body;
  const user = await db.one('SELECT * FROM pengguna_akses WHERE id=$1', [req.user.id]);
  if (!(await sec.checkPassword(lama || '', user.password_hash))) throw fail(400, 'Kata sandi lama salah.');
  if (baru !== ulang) throw fail(400, 'Ulangi kata sandi baru tidak sama.');
  const problem = sec.passwordProblem(baru, pol.password_min_panjang);
  if (problem) throw fail(400, problem);
  const history = await db.many('SELECT password_hash FROM riwayat_password WHERE pengguna_id=$1 ORDER BY dibuat DESC LIMIT $2', [user.id, pol.riwayat_password_jumlah]);
  for (const r of history) if (await sec.checkPassword(baru, r.password_hash)) throw fail(400, `Kata sandi tidak boleh sama dengan ${pol.riwayat_password_jumlah} kata sandi terakhir.`);
  const hash = await sec.hashPassword(baru);
  await db.query('UPDATE pengguna_akses SET password_hash=$2, password_diganti=CURRENT_DATE WHERE id=$1', [user.id, hash]);
  await db.query('INSERT INTO riwayat_password (pengguna_id, password_hash) VALUES ($1,$2)', [user.id, hash]);
  // cabut sesi lain
  await db.query("UPDATE sesi_login SET status='dicabut', berakhir=now() WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND status='aktif' AND id<>$2", [user.id, req.session.sesiId]);
  await audit.log(req, { aksi: 'ganti_password', entitas: 'pengguna_akses', entitasId: user.id });
  delete req.session.mustChangePassword;
  req.flash('ok', 'Kata sandi diganti. Sesi di perangkat lain sudah dikeluarkan.');
  res.redirect('/akun');
}));

router.post('/akun/totp/mulai', h(async (req, res) => {
  req.session.totpSetup = otplib.generateSecret();
  res.redirect('/akun#totp');
}));

router.post('/akun/totp/simpan', h(async (req, res) => {
  const secret = req.session.totpSetup;
  if (!secret) return res.redirect('/akun');
  const code = String(req.body.kode || '').replace(/\D/g, '');
  if (!otplib.verifySync({ secret, token: code, epochTolerance: 30 }).valid) throw fail(400, 'Kode dari aplikasi authenticator salah. Coba lagi.');
  await db.tx(async (t) => {
    await t.query('UPDATE mfa_faktor SET utama=false WHERE pengguna_id=$1', [req.user.id]);
    await t.query("UPDATE mfa_faktor SET status='direset' WHERE pengguna_id=$1 AND jenis='totp'", [req.user.id]);
    await t.query("INSERT INTO mfa_faktor (pengguna_id, jenis, secret_enkripsi, utama) VALUES ($1,'totp',$2,true)", [req.user.id, sec.encrypt(secret)]);
    await t.query('UPDATE pengguna_akses SET mfa_aktif=true WHERE id=$1', [req.user.id]);
  });
  delete req.session.totpSetup;
  await audit.log(req, { aksi: 'aktifkan_totp', entitas: 'pengguna_akses', entitasId: req.user.id });
  req.flash('ok', 'Aplikasi authenticator aktif dan menjadi metode utama.');
  res.redirect('/akun');
}));

router.post('/akun/sesi/:id/cabut', h(async (req, res) => {
  await db.query("UPDATE sesi_login SET status='dicabut', berakhir=now() WHERE id=$1 AND aktor_jenis='pengguna' AND aktor_id=$2", [req.params.id, req.user.id]);
  req.flash('ok', 'Sesi dicabut.');
  res.redirect('/akun');
}));

module.exports = router;
