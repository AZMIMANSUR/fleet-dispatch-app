require('dotenv').config();
process.env.TZ = process.env.TZ || 'Asia/Jakarta';

if (process.env.NODE_ENV === 'production') {
  const s = process.env.APP_SECRET || '';
  if (s.length < 32 || /ganti|dev-secret/i.test(s)) {
    console.error('APP_SECRET wajib diisi string acak minimal 32 karakter di produksi.');
    process.exit(1);
  }
  if (process.env.DEV_SHOW_OTP === '1') {
    console.error('DEV_SHOW_OTP tidak boleh aktif di produksi.');
    process.exit(1);
  }
}

const app = require('./app');
const jobs = require('./services/jobs');

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  console.log(`Armada · Fleet & Dispatch berjalan di http://localhost:${port}`);
  jobs.start();
});
