// Bungkus handler async supaya error diteruskan ke error handler Express
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Ambil angka dari input form; kosong -> null
function num(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/\./g, '').replace(',', '.'));
  return isNaN(n) ? null : n;
}
function str(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}
function arr(v) {
  if (v === undefined || v === null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}

module.exports = { h, fail, num, str, arr };
