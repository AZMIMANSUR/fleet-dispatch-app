// Unggah bukti transaksi (nota BBM, struk tol, parkir, bukti transfer/setor).
// File disimpan di luar folder publik dan hanya bisa dibuka lewat route yang memeriksa hak akses.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { fail } = require('./http');

const DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'storage', 'bukti'));
const MAX_MB = Number(process.env.UPLOAD_MAX_MB || 5);
const MAX_FILES = 20;      // per kirim formulir
const MAX_PER_POS = 5;     // per pos uang jalan

// Jenis file dikenali dari isi (magic number), bukan dari nama atau header browser
const TYPES = [
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', mime: 'image/png', test: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', mime: 'image/webp', test: (b) => b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' },
  { ext: 'pdf', mime: 'application/pdf', test: (b) => b.slice(0, 5).toString('latin1') === '%PDF-' }
];
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';
const ACCEPT_IMG = 'image/jpeg,image/png,image/webp';

const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: MAX_FILES, fields: 200, fieldSize: 64 * 1024 }
});

// Middleware: parse multipart; ubah error multer jadi pesan yang bisa dibaca pengguna
function accept(req, res, next) {
  parser.any()(req, res, (err) => {
    if (!err) return next();
    const msg = {
      LIMIT_FILE_SIZE: `Ukuran file maksimal ${MAX_MB} MB per file.`,
      LIMIT_FILE_COUNT: `Maksimal ${MAX_FILES} file sekali simpan.`
    }[err.code] || 'File tidak bisa diunggah.';
    next(fail(400, msg));
  });
}

function sniff(buf) {
  return TYPES.find((t) => buf.length > 12 && t.test(buf)) || null;
}

function cleanName(name) {
  const base = path.basename(String(name || 'bukti')).replace(/[^\w.\- ()]/g, '_').slice(0, 120);
  return base || 'bukti';
}

// Periksa semua file lebih dulu, baru simpan, supaya tidak ada file yatim kalau salah satu ditolak
function inspect(files, opts = {}) {
  return files.map((file) => {
    if (!file.size) throw fail(400, `File ${cleanName(file.originalname)} kosong.`);
    const type = sniff(file.buffer);
    if (opts.images && (!type || !type.mime.startsWith('image/'))) throw fail(400, `File ${cleanName(file.originalname)} bukan foto JPG, PNG, atau WEBP.`);
    if (!type) throw fail(400, `File ${cleanName(file.originalname)} bukan JPG, PNG, WEBP, atau PDF.`);
    return { file, type };
  });
}

function save({ file, type }) {
  const now = new Date();
  const sub = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}`;
  const key = `${sub}/${crypto.randomBytes(16).toString('hex')}.${type.ext}`;
  fs.mkdirSync(path.join(DIR, sub), { recursive: true });
  fs.writeFileSync(path.join(DIR, key), file.buffer, { flag: 'wx', mode: 0o640 });
  return {
    file_key: key,
    nama_file: cleanName(file.originalname),
    mime: type.mime,
    ukuran: file.size,
    sha256: crypto.createHash('sha256').update(file.buffer).digest('hex')
  };
}

function fullPath(key) {
  const p = path.resolve(DIR, key);
  if (!p.startsWith(DIR + path.sep)) throw fail(400, 'Lokasi file tidak valid.');
  return p;
}

function remove(key) {
  try { fs.unlinkSync(fullPath(key)); } catch (e) { /* file sudah tidak ada */ }
}

module.exports = { accept, inspect, save, fullPath, remove, ACCEPT, ACCEPT_IMG, MAX_MB, MAX_PER_POS, DIR };
