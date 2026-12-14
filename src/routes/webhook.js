// Callback dari gateway WhatsApp: status pesan dan balasan pengemudi.
// POST /webhook/whatsapp  Authorization: Bearer <WA_WEBHOOK_TOKEN>
// Body: { "pesan_id": "...", "status": "terkirim|dibaca|gagal" }
//   atau { "dari": "0812...", "balasan": "SIAP" | "TIBA" | "TIBA 2", "balas_ke": "<pesan_id>" }
//   atau { "dari": "0812...", "lokasi": { "lat": -6.2, "lng": 106.9 } }   (lokasi dibagikan pengemudi)
const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const inbound = require('../services/waInbound');

const router = express.Router();
router.use(express.json({ limit: '15mb' }));

function authorized(req) {
  const expected = process.env.WA_WEBHOOK_TOKEN;
  const got = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!expected || got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

router.post('/whatsapp', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false });
  try {
    const { pesan_id: pesanId, status, dari, balasan, balas_ke: balasKe, lokasi, media } = req.body || {};
    if (pesanId && ['terkirim', 'dibaca', 'gagal'].includes(status)) {
      await db.query(
        `UPDATE notifikasi_wa SET status = CASE WHEN status='dikonfirmasi' THEN status ELSE $2::text END,
           waktu_baca = CASE WHEN $2::text='dibaca' THEN COALESCE(waktu_baca, now()) ELSE waktu_baca END WHERE pesan_id=$1`, [pesanId, status]);
    }
    // TIBA / lokasi dari pengemudi
    if ((dari || balasKe) && (balasan || lokasi || media) && await inbound.handle({ dari, balasan, lokasi, balasKe, media })) {
      return res.json({ ok: true, ditangani: true });
    }
    if ((dari || balasKe) && balasan) {
      // 1) balasan yang mengutip pesan penugasan  2) nomor pengirim -> penugasan terakhir ke nomor itu
      let n = balasKe ? await db.one("SELECT id FROM notifikasi_wa WHERE pesan_id=$1 AND jenis IN ('penugasan','revisi')", [String(balasKe)]) : null;
      if (!n && dari) {
        const digits = String(dari).replace(/\D/g, '').replace(/^62/, '0');
        n = await db.one(
          `SELECT n.id FROM notifikasi_wa n WHERE regexp_replace(n.tujuan, '\\D', '', 'g') = $1 AND n.jenis IN ('penugasan','revisi')
            ORDER BY n.id DESC LIMIT 1`, [digits]);
      }
      if (n) {
        const ok = /^\s*(siap|ok|oke|ya)\b/i.test(balasan);
        await db.query(`UPDATE notifikasi_wa SET balasan=$2, status=CASE WHEN $3::boolean THEN 'dikonfirmasi' ELSE status END, waktu_baca=COALESCE(waktu_baca, now()) WHERE id=$1`,
          [n.id, String(balasan).slice(0, 255), ok]);
      }
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('[webhook]', e.message);
    res.status(500).json({ ok: false });
  }
});

module.exports = router;
