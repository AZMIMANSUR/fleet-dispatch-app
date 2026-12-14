const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const BCRYPT_ROUNDS = 11;

const hashPassword = (pw) => bcrypt.hash(pw, BCRYPT_ROUNDS);
const checkPassword = (pw, hash) => (hash ? bcrypt.compare(pw, hash) : Promise.resolve(false));

// token acak + hash SHA-256 untuk disimpan
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}
function sha256(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}
function otpCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

// Enkripsi secret TOTP (AES-256-GCM) dengan kunci dari APP_SECRET
function key() {
  return crypto.createHash('sha256').update(process.env.APP_SECRET || 'ganti-secret-ini').digest();
}
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}
function decrypt(blob) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64url'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// Aturan kata sandi: panjang minimal, huruf + angka
function passwordProblem(pw, minLen) {
  if (!pw || pw.length < minLen) return `Kata sandi minimal ${minLen} karakter.`;
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Kata sandi harus berisi huruf dan angka.';
  return null;
}

function maskPhone(p) {
  if (!p) return '';
  const d = p.replace(/\D/g, '');
  return d.slice(0, 4) + '-xxxx-' + d.slice(-4);
}

module.exports = { hashPassword, checkPassword, randomToken, sha256, otpCode, encrypt, decrypt, passwordProblem, maskPhone };
