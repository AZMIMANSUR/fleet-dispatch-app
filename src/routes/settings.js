// Pengaturan: pengguna, peran & hak akses, kebijakan keamanan, log audit
const express = require('express');
const db = require('../db');
const audit = require('../lib/audit');
const policy = require('../lib/policy');
const sec = require('../lib/security');
const { MODULES, ACTIONS } = require('../lib/modules');
const { h, fail, num, str } = require('../lib/http');
const { can, clearPermCache } = require('../middleware/auth');

const router = express.Router();
const baseUrl = (req) => process.env.APP_URL || `${req.protocol}://${req.get('host')}`;

// ======================= pengguna =======================
router.get('/pengguna', can('PENGGUNA'), h(async (req, res) => {
  const st = str(req.query.status);
  const rows = await db.many(
    `SELECT u.*, p.nama AS peran_nama, b.nama AS branch_nama, pl.kode AS pool_kode, pl.nama AS pool_nama,
       EXISTS (SELECT 1 FROM mfa_faktor m WHERE m.pengguna_id=u.id AND m.status='aktif') AS punya_mfa
       FROM pengguna_akses u JOIN peran p ON p.id=u.peran_id LEFT JOIN branch b ON b.id=u.branch_id LEFT JOIN pool pl ON pl.id=u.pool_id
      WHERE ($1::text IS NULL OR u.status=$1) ORDER BY u.status='nonaktif', u.nama`, [st]);
  const counts = await db.many('SELECT status, COUNT(*)::int n FROM pengguna_akses GROUP BY status');
  res.render('settings/users', { title: 'Pengguna', rows, counts, st });
}));

async function userForm(req) {
  const peran = await db.many("SELECT * FROM peran WHERE status='aktif' ORDER BY id");
  return {
    peran: req.user.peran_sistem ? peran : peran.filter((p) => !p.sistem),
    branches: await db.many('SELECT id, kode, nama FROM branch ORDER BY nama'),
    pools: await db.many('SELECT id, kode, nama FROM pool WHERE id = ANY($1) ORDER BY kode', [req.allowedPools])
  };
}

function readUser(req, body) {
  const peranId = Number(body.peran_id);
  const lingkup = ['semua', 'branch', 'pool'].includes(body.lingkup) ? body.lingkup : 'pool';
  const v = {
    nama: str(body.nama), email: (str(body.email) || '').toLowerCase(), peran_id: peranId, lingkup,
    branch_id: lingkup === 'branch' ? num(body.branch_id) : null, pool_id: lingkup === 'pool' ? num(body.pool_id) : null,
    wa: str(body.no_whatsapp)
  };
  if (!v.nama || !v.email) throw fail(400, 'Nama dan email wajib.');
  if (lingkup === 'branch' && !v.branch_id) throw fail(400, 'Pilih branch untuk lingkup branch.');
  if (lingkup === 'pool' && !v.pool_id) throw fail(400, 'Pilih pool untuk lingkup pool.');
  // admin hanya bisa memberi lingkup yang ia punya
  if (req.user.lingkup !== 'semua' && lingkup === 'semua') throw fail(403, 'Anda tidak bisa memberi lingkup semua branch.');
  if (v.pool_id && !req.allowedPools.includes(v.pool_id)) throw fail(403, 'Pool di luar lingkup Anda.');
  return v;
}

async function assertRoleAllowed(req, peranId) {
  const p = await db.one('SELECT * FROM peran WHERE id=$1', [peranId]);
  if (!p) throw fail(400, 'Peran tidak ditemukan.');
  if (p.sistem && !req.user.peran_sistem) throw fail(403, 'Hanya Super admin yang bisa memberi peran Super admin.');
  return p;
}

router.get('/pengguna/baru', can('PENGGUNA', 'buat'), h(async (req, res) => {
  res.render('settings/user_form', { title: 'Undang pengguna', u: { lingkup: 'pool', pool_id: req.activePool }, ...(await userForm(req)), detail: null });
}));

router.post('/pengguna', can('PENGGUNA', 'buat'), h(async (req, res) => {
  const v = readUser(req, req.body);
  await assertRoleAllowed(req, v.peran_id);
  if (!v.wa) throw fail(400, 'Nomor WhatsApp wajib untuk verifikasi dua langkah.');
  const token = sec.randomToken();
  const u = await db.tx(async (t) => {
    const exists = await t.one('SELECT id FROM pengguna_akses WHERE lower(email)=$1', [v.email]);
    if (exists) throw fail(400, 'Email sudah terdaftar.');
    const user = await t.one(
      `INSERT INTO pengguna_akses (nama, email, peran_id, lingkup, branch_id, pool_id, status, mfa_aktif) VALUES ($1,$2,$3,$4,$5,$6,'diundang',true) RETURNING *`,
      [v.nama, v.email, v.peran_id, v.lingkup, v.branch_id, v.pool_id]);
    await t.query("INSERT INTO mfa_faktor (pengguna_id, jenis, tujuan, utama) VALUES ($1,'whatsapp',$2,true)", [user.id, v.wa]);
    await t.query("INSERT INTO token_akun (pengguna_id, jenis, token_hash, dibuat_oleh, kedaluwarsa) VALUES ($1,'undangan',$2,$3, now() + interval '72 hours')", [user.id, sec.sha256(token), req.user.id]);
    await audit.log(req, { aksi: 'buat', modul: 'PENGGUNA', entitas: 'pengguna_akses', entitasId: user.id, keterangan: 'Undang ' + user.email, baru: { ...v } }, t);
    return user;
  });
  req.session.lastLink = { userId: u.id, url: `${baseUrl(req)}/aktivasi/${token}`, jenis: 'undangan (berlaku 72 jam)' };
  req.flash('ok', `${u.nama} diundang. Kirim tautan aktivasi kepadanya.`);
  res.redirect('/pengaturan/pengguna/' + u.id);
}));

router.get('/pengguna/:id', can('PENGGUNA'), h(async (req, res) => {
  const u = await db.one(`SELECT u.*, p.nama AS peran_nama, p.sistem FROM pengguna_akses u JOIN peran p ON p.id=u.peran_id WHERE u.id=$1`, [req.params.id]);
  if (!u) throw fail(404, 'Pengguna tidak ditemukan.');
  const mfa = await db.many("SELECT * FROM mfa_faktor WHERE pengguna_id=$1 AND status='aktif' ORDER BY utama DESC", [u.id]);
  const sesi = await db.many("SELECT * FROM sesi_login WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND status='aktif' ORDER BY aktivitas_terakhir DESC", [u.id]);
  const log = await db.many(
    `SELECT l.*, m.nama AS modul FROM log_audit l LEFT JOIN modul m ON m.id=l.modul_id
      WHERE (l.aktor_jenis='pengguna' AND l.aktor_id=$1) OR (l.entitas='pengguna_akses' AND l.entitas_id=$1) ORDER BY l.waktu DESC LIMIT 15`, [u.id]);
  const attempts = await db.many("SELECT * FROM percobaan_login WHERE aktor_jenis='pengguna' AND aktor_id=$1 ORDER BY waktu DESC LIMIT 8", [u.id]);
  const link = req.session.lastLink && req.session.lastLink.userId === u.id ? req.session.lastLink : null;
  delete req.session.lastLink;
  u.no_whatsapp = (mfa.find((m) => m.jenis === 'whatsapp') || {}).tujuan;
  res.render('settings/user_form', { title: u.nama, u, ...(await userForm(req)), detail: { mfa, sesi, log, attempts, link } });
}));

router.post('/pengguna/:id', can('PENGGUNA', 'ubah'), h(async (req, res) => {
  const old = await db.one('SELECT u.*, p.sistem FROM pengguna_akses u JOIN peran p ON p.id=u.peran_id WHERE u.id=$1', [req.params.id]);
  if (!old) throw fail(404, 'Pengguna tidak ditemukan.');
  if (old.sistem && !req.user.peran_sistem) throw fail(403, 'Hanya Super admin yang bisa mengubah akun Super admin.');
  const v = readUser(req, req.body);
  await assertRoleAllowed(req, v.peran_id);
  if (old.id === req.user.id && v.peran_id !== old.peran_id) throw fail(400, 'Anda tidak bisa mengubah peran akun sendiri.');
  await db.tx(async (t) => {
    await t.query('UPDATE pengguna_akses SET nama=$2, email=$3, peran_id=$4, lingkup=$5, branch_id=$6, pool_id=$7, updated_at=now() WHERE id=$1',
      [old.id, v.nama, v.email, v.peran_id, v.lingkup, v.branch_id, v.pool_id]);
    if (v.wa) {
      const f = await t.one("SELECT id FROM mfa_faktor WHERE pengguna_id=$1 AND jenis='whatsapp' AND status='aktif'", [old.id]);
      if (f) await t.query('UPDATE mfa_faktor SET tujuan=$2 WHERE id=$1', [f.id, v.wa]);
      else await t.query("INSERT INTO mfa_faktor (pengguna_id, jenis, tujuan, utama) VALUES ($1,'whatsapp',$2, NOT EXISTS (SELECT 1 FROM mfa_faktor WHERE pengguna_id=$1 AND status='aktif'))", [old.id, v.wa]);
    }
    // perubahan peran/lingkup: cabut sesi agar hak baru langsung berlaku
    if (v.peran_id !== old.peran_id || v.lingkup !== old.lingkup || v.pool_id !== old.pool_id || v.branch_id !== old.branch_id) {
      await t.query("UPDATE sesi_login SET status='dicabut', berakhir=now() WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND status='aktif' AND id<>$2", [old.id, req.session.sesiId]);
    }
    await audit.log(req, { aksi: 'ubah', modul: 'PENGGUNA', entitas: 'pengguna_akses', entitasId: old.id,
      lama: { peran_id: old.peran_id, lingkup: old.lingkup, branch_id: old.branch_id, pool_id: old.pool_id, email: old.email },
      baru: { peran_id: v.peran_id, lingkup: v.lingkup, branch_id: v.branch_id, pool_id: v.pool_id, email: v.email } }, t);
  });
  req.flash('ok', 'Pengguna disimpan. Bila peran atau lingkup berubah, sesinya dikeluarkan.');
  res.redirect('/pengaturan/pengguna/' + old.id);
}));

router.post('/pengguna/:id/aksi', can('PENGGUNA', 'ubah'), h(async (req, res) => {
  const u = await db.one('SELECT u.*, p.sistem FROM pengguna_akses u JOIN peran p ON p.id=u.peran_id WHERE u.id=$1', [req.params.id]);
  if (!u) throw fail(404, 'Pengguna tidak ditemukan.');
  if (u.sistem && !req.user.peran_sistem) throw fail(403, 'Hanya Super admin yang bisa mengelola akun Super admin.');
  const aksi = req.body.aksi;
  if (u.id === req.user.id && ['nonaktifkan', 'cabut_sesi'].includes(aksi)) throw fail(400, 'Tidak bisa dilakukan pada akun sendiri.');
  let msg;
  if (aksi === 'buka_kunci') {
    await db.query("UPDATE pengguna_akses SET status='aktif', gagal_login=0, terkunci_sampai=NULL WHERE id=$1 AND status='terkunci'", [u.id]);
    msg = 'Akun dibuka.';
  } else if (aksi === 'reset_password' || aksi === 'kirim_ulang_undangan') {
    const token = sec.randomToken();
    const jenis = aksi === 'reset_password' ? 'reset_password' : 'undangan';
    await db.query(`INSERT INTO token_akun (pengguna_id, jenis, token_hash, dibuat_oleh, kedaluwarsa) VALUES ($1,$2,$3,$4, now() + $5::interval)`,
      [u.id, jenis, sec.sha256(token), req.user.id, jenis === 'undangan' ? '72 hours' : '1 hour']);
    req.session.lastLink = { userId: u.id, url: `${baseUrl(req)}/${jenis === 'undangan' ? 'aktivasi' : 'reset'}/${token}`, jenis: jenis === 'undangan' ? 'undangan (berlaku 72 jam)' : 'reset kata sandi (berlaku 1 jam)' };
    msg = 'Tautan dibuat. Kirim ke pengguna lewat kanal resmi.';
  } else if (aksi === 'reset_2fa') {
    await db.query("UPDATE mfa_faktor SET status='direset' WHERE pengguna_id=$1 AND jenis='totp'", [u.id]);
    await db.query("UPDATE mfa_faktor SET utama=true WHERE pengguna_id=$1 AND jenis='whatsapp' AND status='aktif'", [u.id]);
    await db.query("UPDATE perangkat_dipercaya SET status='dicabut' WHERE aktor_jenis='pengguna' AND aktor_id=$1", [u.id]);
    msg = 'Authenticator dan perangkat diingat direset. Verifikasi kembali memakai WhatsApp.';
  } else if (aksi === 'cabut_sesi') {
    await db.query("UPDATE sesi_login SET status='dicabut', berakhir=now() WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND status='aktif'", [u.id]);
    await db.query("UPDATE perangkat_dipercaya SET status='dicabut' WHERE aktor_jenis='pengguna' AND aktor_id=$1", [u.id]);
    msg = 'Semua sesi dikeluarkan.';
  } else if (aksi === 'nonaktifkan') {
    await db.query("UPDATE pengguna_akses SET status='nonaktif' WHERE id=$1", [u.id]);
    await db.query("UPDATE sesi_login SET status='dicabut', berakhir=now() WHERE aktor_jenis='pengguna' AND aktor_id=$1 AND status='aktif'", [u.id]);
    msg = 'Pengguna dinonaktifkan dan dikeluarkan dari semua sesi.';
  } else if (aksi === 'aktifkan') {
    if (!u.password_hash) throw fail(400, 'Pengguna belum mengaktifkan akun. Kirim ulang undangan.');
    await db.query("UPDATE pengguna_akses SET status='aktif', gagal_login=0 WHERE id=$1", [u.id]);
    msg = 'Pengguna diaktifkan.';
  } else throw fail(400, 'Aksi tidak dikenal.');
  await audit.log(req, { aksi: aksi === 'buka_kunci' ? 'buka_kunci' : 'ubah', modul: 'PENGGUNA', entitas: 'pengguna_akses', entitasId: u.id, keterangan: aksi });
  req.flash('ok', msg);
  res.redirect('/pengaturan/pengguna/' + u.id);
}));

// ======================= peran & hak akses =======================
router.get('/peran', can('PERAN'), h(async (req, res) => {
  const roles = await db.many(`SELECT p.*, (SELECT COUNT(*)::int FROM pengguna_akses u WHERE u.peran_id=p.id AND u.status<>'nonaktif') AS users FROM peran p ORDER BY p.id`);
  const sel = roles.find((r) => r.id === Number(req.query.peran)) || roles[0];
  const grants = await db.many('SELECT h.*, m.kode FROM hak_akses h JOIN modul m ON m.id=h.modul_id WHERE h.peran_id=$1', [sel.id]);
  const g = Object.fromEntries(grants.map((x) => [x.kode, x]));
  const pol = await db.many('SELECT * FROM kebijakan_keamanan ORDER BY id');
  res.render('settings/roles', { title: 'Peran & hak akses', roles, sel, g, MODULES, ACTIONS, pol, POLICY_GROUPS });
}));

router.post('/peran', can('PERAN', 'buat'), h(async (req, res) => {
  const kode = (str(req.body.kode) || '').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (!kode || !str(req.body.nama)) throw fail(400, 'Kode dan nama peran wajib.');
  const src = num(req.body.salin_dari);
  const p = await db.tx(async (t) => {
    const r = await t.one('INSERT INTO peran (kode, nama, deskripsi, lingkup_default) VALUES ($1,$2,$3,$4) RETURNING *',
      [kode, str(req.body.nama), str(req.body.deskripsi), ['semua', 'branch', 'pool'].includes(req.body.lingkup_default) ? req.body.lingkup_default : 'pool']);
    await t.query(`INSERT INTO hak_akses (peran_id, modul_id, lihat, buat, ubah, hapus, setujui, ekspor)
       SELECT $1, m.id, COALESCE(h.lihat,false), COALESCE(h.buat,false), COALESCE(h.ubah,false), COALESCE(h.hapus,false), COALESCE(h.setujui,false), COALESCE(h.ekspor,false)
         FROM modul m LEFT JOIN hak_akses h ON h.modul_id=m.id AND h.peran_id=$2`, [r.id, src || 0]);
    return r;
  });
  await audit.log(req, { aksi: 'buat', modul: 'PERAN', entitas: 'peran', entitasId: p.id, keterangan: p.nama });
  req.flash('ok', `Peran ${p.nama} dibuat.`);
  res.redirect('/pengaturan/peran?peran=' + p.id);
}));

router.post('/peran/:id', can('PERAN', 'ubah'), h(async (req, res) => {
  const p = await db.one('SELECT * FROM peran WHERE id=$1', [req.params.id]);
  if (!p) throw fail(404, 'Peran tidak ditemukan.');
  if (p.sistem) throw fail(400, 'Hak peran Super admin tidak bisa diubah.');
  const before = await db.many('SELECT m.kode, h.lihat, h.buat, h.ubah, h.hapus, h.setujui, h.ekspor FROM hak_akses h JOIN modul m ON m.id=h.modul_id WHERE h.peran_id=$1', [p.id]);
  const after = {};
  await db.tx(async (t) => {
    await t.query('UPDATE peran SET nama=$2, deskripsi=$3, lingkup_default=$4, updated_at=now() WHERE id=$1',
      [p.id, str(req.body.nama) || p.nama, str(req.body.deskripsi), ['semua', 'branch', 'pool'].includes(req.body.lingkup_default) ? req.body.lingkup_default : p.lingkup_default]);
    for (const m of MODULES) {
      const vals = ACTIONS.map(([code, col]) => m.aksi.includes(code) && req.body[`${m.kode}_${col}`] === '1');
      // tanpa "lihat", hak lain tidak berarti
      if (!vals[0]) vals.fill(false);
      after[m.kode] = vals;
      await t.query(
        `INSERT INTO hak_akses (peran_id, modul_id, lihat, buat, ubah, hapus, setujui, ekspor)
         SELECT $1, id, $3, $4, $5, $6, $7, $8 FROM modul WHERE kode=$2
         ON CONFLICT (peran_id, modul_id) DO UPDATE SET lihat=EXCLUDED.lihat, buat=EXCLUDED.buat, ubah=EXCLUDED.ubah, hapus=EXCLUDED.hapus, setujui=EXCLUDED.setujui, ekspor=EXCLUDED.ekspor`,
        [p.id, m.kode, ...vals]);
    }
    await audit.log(req, { aksi: 'ubah_hak_akses', modul: 'PERAN', entitas: 'peran', entitasId: p.id, keterangan: p.nama, lama: before, baru: after }, t);
  });
  clearPermCache();
  req.flash('ok', `Hak akses ${p.nama} disimpan dan langsung berlaku.`);
  res.redirect('/pengaturan/peran?peran=' + p.id);
}));

// Tampilan & batas nilai kebijakan keamanan, dikelompokkan per topik
const POLICY_GROUPS = [
  { judul: 'Kata sandi', ket: 'Aturan saat pengguna membuat atau mengganti kata sandi.', items: [
    { kunci: 'password_min_panjang', label: 'Panjang minimal', satuan: 'karakter', min: 8, max: 64, bantu: 'Minimal 8.' },
    { kunci: 'password_kedaluwarsa_hari', label: 'Wajib diganti setiap', satuan: 'hari', min: 0, max: 365, bantu: '0 = tidak pernah kedaluwarsa.' },
    { kunci: 'riwayat_password_jumlah', label: 'Tidak boleh sama dengan', satuan: 'sandi terakhir', min: 0, max: 24, bantu: '0 = boleh dipakai ulang.' }
  ] },
  { judul: 'Login & penguncian', ket: 'Perlindungan dari tebak-tebakan kata sandi.', items: [
    { kunci: 'gagal_login_maks', label: 'Kunci akun setelah salah', satuan: 'kali', min: 3, max: 20, bantu: 'Minimal 3.' },
    { kunci: 'kunci_menit', label: 'Lama penguncian', satuan: 'menit', min: 1, max: 1440 }
  ] },
  { judul: 'Verifikasi dua langkah', ket: 'Kode OTP lewat WhatsApp atau aplikasi authenticator.', items: [
    { kunci: 'mfa_wajib', label: 'Verifikasi dua langkah', pilihan: [['1', 'Wajib untuk semua pengguna'], ['0', 'Hanya pengguna yang sudah punya']], bantu: 'Opsional: pengguna tanpa nomor WA / authenticator bisa masuk dengan kata sandi saja.' },
    { kunci: 'otp_berlaku_menit', label: 'Kode OTP berlaku', satuan: 'menit', min: 1, max: 30 },
    { kunci: 'ingat_perangkat_hari', label: 'Ingat perangkat selama', satuan: 'hari', min: 0, max: 90, bantu: '0 = selalu minta kode.' }
  ] },
  { judul: 'Sesi & audit', ket: 'Lama sesi login dan penyimpanan jejak aktivitas.', items: [
    { kunci: 'sesi_timeout_menit', label: 'Keluar otomatis bila tidak aktif', satuan: 'menit', min: 5, max: 720 },
    { kunci: 'audit_retensi_hari', label: 'Simpan log audit selama', satuan: 'hari', min: 90, max: 3650, bantu: 'Acuan arsip. Log audit tidak dihapus otomatis oleh aplikasi.' }
  ] }
];
const POLICY_META = Object.fromEntries(POLICY_GROUPS.flatMap((g) => g.items.map((i) => [i.kunci, i])));

router.post('/kebijakan', h(async (req, res) => {
  if (!req.user.peran_sistem) throw fail(403, 'Hanya Super admin yang bisa mengubah kebijakan keamanan.');
  const rows = await db.many('SELECT * FROM kebijakan_keamanan');
  const changes = {};
  await db.tx(async (t) => {
    for (const r of rows) {
      const v = num(req.body[r.kunci]);
      const m = POLICY_META[r.kunci];
      if (v === null || String(v) === r.nilai) continue;
      if (!Number.isInteger(v) || v < 0) throw fail(400, `${m ? m.label : r.keterangan}: isi bilangan bulat.`);
      if (m && m.pilihan && !m.pilihan.some((o) => o[0] === String(v))) throw fail(400, `${m.label}: pilihan tidak valid.`);
      if (m && m.min !== undefined && (v < m.min || v > m.max)) throw fail(400, `${m.label}: isi antara ${m.min} dan ${m.max} ${m.satuan}.`);
      await t.query('UPDATE kebijakan_keamanan SET nilai=$2, diubah_oleh=$3 WHERE id=$1', [r.id, String(v), req.user.id]);
      changes[r.kunci] = [r.nilai, String(v)];
    }
    await audit.log(req, { aksi: 'ubah', modul: 'PERAN', entitas: 'kebijakan_keamanan', keterangan: 'Ubah kebijakan keamanan', baru: changes }, t);
  });
  policy.invalidate();
  req.flash('ok', Object.keys(changes).length ? 'Kebijakan keamanan disimpan.' : 'Tidak ada perubahan.');
  const tab = /^kb-[\w-]{1,20}$/.test(req.body._tab || '') ? req.body._tab : 'kebijakan';
  res.redirect('/pengaturan/peran#' + tab);
}));

// ======================= log audit =======================
router.get('/audit', can('AUDIT'), h(async (req, res) => {
  const aksi = str(req.query.aksi), q = str(req.query.q);
  const rows = await db.many(
    `SELECT l.*, u.nama AS aktor, m.nama AS modul FROM log_audit l LEFT JOIN pengguna_akses u ON l.aktor_jenis='pengguna' AND u.id=l.aktor_id
       LEFT JOIN modul m ON m.id=l.modul_id
      WHERE ($1::text IS NULL OR l.aksi=$1) AND ($2::text IS NULL OR u.nama ILIKE '%'||$2||'%' OR l.keterangan ILIKE '%'||$2||'%' OR l.entitas ILIKE '%'||$2||'%')
      ORDER BY l.waktu DESC LIMIT 300`, [aksi, q]);
  const aksiList = await db.many('SELECT DISTINCT aksi FROM log_audit ORDER BY aksi');
  const gagal = await db.many(`SELECT identitas, ip, alasan, waktu FROM percobaan_login WHERE NOT berhasil ORDER BY waktu DESC LIMIT 20`);
  res.render('settings/audit', { title: 'Log audit', rows, aksiList, aksi, q, gagal });
}));

module.exports = router;
