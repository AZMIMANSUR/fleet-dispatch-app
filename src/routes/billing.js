// Rekonsiliasi tagihan berbasis SA dan invoice
const express = require('express');
const db = require('../db');
const audit = require('../lib/audit');
const f = require('../lib/format');
const { h, fail, num, str, arr } = require('../lib/http');
const { can } = require('../middleware/auth');

const router = express.Router();
const PPN = () => Number(process.env.PPN_PERSEN || 11);
const STAGES = ['kumpulkan', 'cek_internal', 'statement_terkirim', 'pencocokan', 'selesai'];

// SA yang boleh ditagih: POD final, belum ditagih, trip dalam lingkup pool
const SA_READY = `sa.status IN ('diterima','dengan_catatan') AND sa.status_tagih='belum' AND t.pool_id = ANY($1)`;

router.get('/', can('REKONSILIASI'), h(async (req, res) => {
  const st = str(req.query.status);
  const list = await db.many(
    `SELECT r.*, c.nama AS pelanggan,
       (SELECT COUNT(*)::int FROM rekonsiliasi_item i WHERE i.rekonsiliasi_id=r.id) AS items,
       (SELECT COUNT(*)::int FROM rekonsiliasi_item i WHERE i.rekonsiliasi_id=r.id AND i.status='disanggah') AS sanggah,
       inv.no_invoice, inv.id AS invoice_id
       FROM rekonsiliasi r JOIN pelanggan c ON c.id=r.pelanggan_id LEFT JOIN invoice inv ON inv.rekonsiliasi_id=r.id
      WHERE ($1::text IS NULL OR r.status=$1) ORDER BY r.status='selesai', r.periode_akhir DESC LIMIT 100`, [st]);
  const ready = await db.many(
    `SELECT c.id, c.nama, c.siklus_tagih, COUNT(sa.id)::int n, COUNT(sa.id) FILTER (WHERE sa.fisik_kembali IS NOT NULL)::int fisik,
            COALESCE(SUM(od.tarif_drop),0) nilai, MIN(t.tanggal)::text dari, MAX(t.tanggal)::text sampai
       FROM surat_angkut sa JOIN trip_stop ts ON ts.id=sa.trip_stop_id JOIN trip t ON t.id=ts.trip_id
       JOIN order_drop od ON od.id=ts.order_drop_id JOIN orders o ON o.id=od.order_id JOIN pelanggan c ON c.id=o.pelanggan_id
      WHERE ${SA_READY} GROUP BY c.id ORDER BY nilai DESC`, [req.allowedPools]);
  res.render('billing/list', { title: 'Rekonsiliasi tagihan', list, ready, st, STAGES });
}));

router.post('/rekonsiliasi', can('REKONSILIASI', 'buat'), h(async (req, res) => {
  const pelangganId = Number(req.body.pelanggan_id);
  const { dari, sampai } = req.body;
  if (!pelangganId || !dari || !sampai) throw fail(400, 'Pilih pelanggan dan periode.');
  const fisikSaja = req.body.fisik === '1';
  const r = await db.tx(async (t) => {
    const sas = await t.many(
      `SELECT sa.id, od.tarif_drop FROM surat_angkut sa JOIN trip_stop ts ON ts.id=sa.trip_stop_id JOIN trip t ON t.id=ts.trip_id
         JOIN order_drop od ON od.id=ts.order_drop_id JOIN orders o ON o.id=od.order_id
        WHERE ${SA_READY} AND o.pelanggan_id=$2 AND t.tanggal BETWEEN $3 AND $4 AND ($5::boolean IS FALSE OR sa.fisik_kembali IS NOT NULL)
        ORDER BY t.tanggal, sa.no_sa FOR UPDATE OF sa`, [req.allowedPools, pelangganId, dari, sampai, fisikSaja]);
    if (!sas.length) throw fail(400, 'Tidak ada SA siap ditagih untuk pelanggan dan periode ini.');
    const c = await t.one('SELECT kode FROM pelanggan WHERE id=$1', [pelangganId]);
    const no = await db.nextNumber(t, 'rekonsiliasi', 'no_rek', `REK-${c.kode}-${sampai.slice(2).replace(/-/g, '')}-`, 2);
    const rek = await t.one(
      `INSERT INTO rekonsiliasi (no_rek, pelanggan_id, periode_mulai, periode_akhir, batas_respons, status)
       VALUES ($1,$2,$3,$4, CURRENT_DATE + 7, 'cek_internal') RETURNING *`, [no, pelangganId, dari, sampai]);
    for (const s of sas) await t.query('INSERT INTO rekonsiliasi_item (rekonsiliasi_id, sa_id, nilai) VALUES ($1,$2,$3)', [rek.id, s.id, s.tarif_drop]);
    await t.query("UPDATE surat_angkut SET status_tagih='rekonsiliasi' WHERE id = ANY($1)", [sas.map((s) => s.id)]);
    await t.query('UPDATE rekonsiliasi SET total_nilai=$2 WHERE id=$1', [rek.id, sas.reduce((a, s) => a + Number(s.tarif_drop), 0)]);
    return rek;
  });
  await audit.log(req, { aksi: 'buat', modul: 'REKONSILIASI', entitas: 'rekonsiliasi', entitasId: r.id, keterangan: r.no_rek });
  req.flash('ok', `${r.no_rek} dibuat. Lakukan cek internal sebelum statement dikirim ke pelanggan.`);
  res.redirect('/billing/' + r.id);
}));

// ---------- SA fisik ----------
router.get('/sa', can('REKONSILIASI'), h(async (req, res) => {
  const rows = await db.many(
    `SELECT sa.*, t.no_trip, t.tanggal, od.nama_penerima, c.nama AS pelanggan, o.no_po
       FROM surat_angkut sa JOIN trip_stop ts ON ts.id=sa.trip_stop_id JOIN trip t ON t.id=ts.trip_id
       JOIN order_drop od ON od.id=ts.order_drop_id JOIN orders o ON o.id=od.order_id JOIN pelanggan c ON c.id=o.pelanggan_id
      WHERE t.pool_id = ANY($1) AND sa.status <> 'terbit' AND sa.fisik_kembali IS NULL ORDER BY t.tanggal, sa.no_sa LIMIT 300`, [req.allowedPools]);
  res.render('billing/sa', { title: 'SA fisik belum kembali', rows });
}));

router.post('/sa/kembali', can('REKONSILIASI', 'ubah'), h(async (req, res) => {
  const ids = arr(req.body.sa).map(Number);
  if (!ids.length) throw fail(400, 'Pilih SA yang sudah diterima kantor.');
  const r = await db.query(
    `UPDATE surat_angkut sa SET fisik_kembali=CURRENT_DATE FROM trip_stop ts JOIN trip t ON t.id=ts.trip_id
      WHERE sa.trip_stop_id=ts.id AND sa.id = ANY($1) AND t.pool_id = ANY($2) AND sa.fisik_kembali IS NULL`, [ids, req.allowedPools]);
  await audit.log(req, { aksi: 'ubah', modul: 'REKONSILIASI', entitas: 'surat_angkut', keterangan: `${r.rowCount} SA fisik diterima` });
  req.flash('ok', `${r.rowCount} SA fisik dicatat sudah kembali.`);
  res.redirect('/billing/sa');
}));

// ---------- invoice ----------
router.get('/invoice', can('REKONSILIASI'), h(async (req, res) => {
  const rows = await db.many(
    `SELECT i.*, c.nama AS pelanggan, r.no_rek, (i.status<>'lunas' AND i.jatuh_tempo < CURRENT_DATE) AS lewat
       FROM invoice i JOIN pelanggan c ON c.id=i.pelanggan_id JOIN rekonsiliasi r ON r.id=i.rekonsiliasi_id
      ORDER BY i.status='lunas', i.jatuh_tempo LIMIT 200`);
  res.render('billing/invoice', { title: 'Invoice', rows });
}));

router.post('/invoice/:id/status', can('REKONSILIASI', 'ubah'), h(async (req, res) => {
  const st = ['dibayar_sebagian', 'lunas'].includes(req.body.status) ? req.body.status : null;
  if (!st) throw fail(400, 'Status tidak valid.');
  const inv = await db.one('UPDATE invoice SET status=$2 WHERE id=$1 RETURNING *', [req.params.id, st]);
  await audit.log(req, { aksi: 'ubah', modul: 'REKONSILIASI', entitas: 'invoice', entitasId: inv.id, keterangan: `${inv.no_invoice} ${st}` });
  req.flash('ok', `${inv.no_invoice} ditandai ${f.statusLabel(st).toLowerCase()}.`);
  res.redirect('/billing/invoice');
}));

// ---------- detail rekonsiliasi ----------
async function loadRek(id) {
  const r = await db.one(
    `SELECT r.*, c.nama AS pelanggan, c.top_hari, c.kontak, inv.id AS invoice_id, inv.no_invoice, inv.total AS invoice_total
       FROM rekonsiliasi r JOIN pelanggan c ON c.id=r.pelanggan_id LEFT JOIN invoice inv ON inv.rekonsiliasi_id=r.id WHERE r.id=$1`, [id]);
  if (!r) throw fail(404, 'Rekonsiliasi tidak ditemukan.');
  return r;
}
async function recalc(t, id) {
  await t.query(`UPDATE rekonsiliasi SET total_nilai=(SELECT COALESCE(SUM(nilai + COALESCE(koreksi,0)),0) FROM rekonsiliasi_item
     WHERE rekonsiliasi_id=$1 AND status NOT IN ('dibatalkan','ditahan')) WHERE id=$1`, [id]);
}

router.get('/:id', can('REKONSILIASI'), h(async (req, res) => {
  const r = await loadRek(req.params.id);
  const items = await db.many(
    `SELECT i.*, sa.no_sa, sa.koli_kirim, sa.koli_terima, sa.fisik_kembali, sa.penerima, t.tanggal, t.no_trip, od.nama_penerima, o.no_po, dp.nama_zona,
       (SELECT string_agg(b.jenis || ': ' || b.keterangan, '; ') FROM berita_acara b WHERE b.sa_id=sa.id) AS ba
       FROM rekonsiliasi_item i JOIN surat_angkut sa ON sa.id=i.sa_id JOIN trip_stop ts ON ts.id=sa.trip_stop_id JOIN trip t ON t.id=ts.trip_id
       JOIN order_drop od ON od.id=ts.order_drop_id JOIN orders o ON o.id=od.order_id LEFT JOIN drop_point dp ON dp.id=od.drop_point_id
      WHERE i.rekonsiliasi_id=$1 ORDER BY t.tanggal, sa.no_sa`, [r.id]);
  const sum = (fn) => items.filter(fn).reduce((a, i) => a + Number(i.nilai) + Number(i.koreksi || 0), 0);
  const summary = {
    total: sum((i) => !['dibatalkan', 'ditahan'].includes(i.status)),
    disetujui: sum((i) => ['disetujui', 'dikoreksi'].includes(i.status)),
    sanggah: items.filter((i) => i.status === 'disanggah').length,
    belum: items.filter((i) => i.status === 'siap').length,
    ditahan: items.filter((i) => i.status === 'ditahan').length
  };
  res.render('billing/detail', { title: r.no_rek, r, items, summary, STAGES, ppn: PPN() });
}));

router.post('/:id/item/:iid', can('REKONSILIASI', 'ubah'), h(async (req, res) => {
  const r = await loadRek(req.params.id);
  if (r.status === 'selesai') throw fail(400, 'Rekonsiliasi sudah selesai.');
  const item = await db.one('SELECT * FROM rekonsiliasi_item WHERE id=$1 AND rekonsiliasi_id=$2', [req.params.iid, r.id]);
  if (!item) throw fail(404, 'Item tidak ditemukan.');
  const aksi = req.body.aksi;
  await db.tx(async (t) => {
    if (aksi === 'setujui') await t.query("UPDATE rekonsiliasi_item SET status=CASE WHEN koreksi IS NOT NULL THEN 'dikoreksi' ELSE 'disetujui' END WHERE id=$1", [item.id]);
    else if (aksi === 'sanggah') {
      if (!str(req.body.alasan)) throw fail(400, 'Isi alasan sanggahan dari pelanggan.');
      await t.query("UPDATE rekonsiliasi_item SET status='disanggah', sanggahan=$2 WHERE id=$1", [item.id, str(req.body.alasan)]);
    } else if (aksi === 'koreksi') {
      const baru = num(req.body.nilai_baru);
      if (baru === null || baru < 0) throw fail(400, 'Isi nilai baru yang disepakati.');
      await t.query("UPDATE rekonsiliasi_item SET status='dikoreksi', koreksi=$2 WHERE id=$1", [item.id, baru - Number(item.nilai)]);
    } else if (aksi === 'tahan') await t.query("UPDATE rekonsiliasi_item SET status='ditahan' WHERE id=$1", [item.id]);
    else if (aksi === 'batal') await t.query("UPDATE rekonsiliasi_item SET status='dibatalkan' WHERE id=$1", [item.id]);
    else if (aksi === 'buka') await t.query("UPDATE rekonsiliasi_item SET status='siap' WHERE id=$1", [item.id]);
    else throw fail(400, 'Aksi tidak dikenal.');
    await recalc(t, r.id);
  });
  await audit.log(req, { aksi: 'ubah', modul: 'REKONSILIASI', entitas: 'rekonsiliasi_item', entitasId: item.id, keterangan: `${r.no_rek} ${aksi}`, lama: { status: item.status, koreksi: item.koreksi } });
  res.redirect('/billing/' + r.id + '#item-' + item.id);
}));

router.post('/:id/setujui-semua', can('REKONSILIASI', 'ubah'), h(async (req, res) => {
  const r = await loadRek(req.params.id);
  const x = await db.tx(async (t) => {
    const q = await t.query("UPDATE rekonsiliasi_item SET status='disetujui' WHERE rekonsiliasi_id=$1 AND status='siap'", [r.id]);
    await recalc(t, r.id);
    return q.rowCount;
  });
  req.flash('ok', `${x} SA ditandai disetujui pelanggan.`);
  res.redirect('/billing/' + r.id);
}));

router.post('/:id/tahap', can('REKONSILIASI', 'ubah'), h(async (req, res) => {
  const r = await loadRek(req.params.id);
  const i = STAGES.indexOf(r.status);
  if (i < 0 || i >= STAGES.indexOf('pencocokan')) throw fail(400, 'Tahap berikutnya adalah penerbitan invoice.');
  const next = STAGES[i + 1];
  await db.query('UPDATE rekonsiliasi SET status=$2::text, batas_respons=CASE WHEN $2::text=\'statement_terkirim\' THEN CURRENT_DATE + 7 ELSE batas_respons END WHERE id=$1', [r.id, next]);
  await audit.log(req, { aksi: 'ubah', modul: 'REKONSILIASI', entitas: 'rekonsiliasi', entitasId: r.id, keterangan: `${r.no_rek} → ${next}` });
  req.flash('ok', `Tahap: ${f.statusLabel(next)}.`);
  res.redirect('/billing/' + r.id);
}));

router.post('/:id/invoice', can('REKONSILIASI', 'setujui'), h(async (req, res) => {
  const r = await loadRek(req.params.id);
  if (r.status !== 'pencocokan') throw fail(400, 'Invoice diterbitkan setelah tahap pencocokan pelanggan.');
  const inv = await db.tx(async (t) => {
    const items = await t.many('SELECT * FROM rekonsiliasi_item WHERE rekonsiliasi_id=$1 FOR UPDATE', [r.id]);
    if (items.some((i) => i.status === 'disanggah')) throw fail(400, 'Masih ada sanggahan terbuka. Koreksi, setujui, tahan, atau batalkan dulu.');
    if (items.some((i) => i.status === 'siap')) throw fail(400, 'Masih ada SA yang belum dikonfirmasi pelanggan.');
    // SA ditahan dikeluarkan dan kembali ke antrean tagih
    const held = items.filter((i) => i.status === 'ditahan');
    if (held.length) {
      await t.query("UPDATE surat_angkut SET status_tagih='belum' WHERE id = ANY($1)", [held.map((i) => i.sa_id)]);
      await t.query('DELETE FROM rekonsiliasi_item WHERE id = ANY($1)', [held.map((i) => i.id)]);
    }
    const billable = items.filter((i) => ['disetujui', 'dikoreksi'].includes(i.status));
    if (!billable.length) throw fail(400, 'Tidak ada SA yang bisa ditagih.');
    const subtotal = billable.reduce((a, i) => a + Number(i.nilai) + Number(i.koreksi || 0), 0);
    const pajak = Math.round((subtotal * PPN()) / 100);
    const today = f.isoDate(new Date());
    const no = await db.nextNumber(t, 'invoice', 'no_invoice', `INV-${today.slice(2, 7).replace('-', '')}-`, 4);
    const invoice = await t.one(
      `INSERT INTO invoice (no_invoice, rekonsiliasi_id, pelanggan_id, tanggal, subtotal, pajak, total, jatuh_tempo)
       VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6, CURRENT_DATE + $7::int) RETURNING *`,
      [no, r.id, r.pelanggan_id, subtotal, pajak, subtotal + pajak, r.top_hari]);
    await t.query("UPDATE surat_angkut SET status_tagih='ditagih' WHERE id = ANY($1)", [billable.map((i) => i.sa_id)]);
    await t.query("UPDATE rekonsiliasi SET status='selesai', total_nilai=$2 WHERE id=$1", [r.id, subtotal]);
    return invoice;
  });
  await audit.log(req, { aksi: 'setujui', modul: 'REKONSILIASI', entitas: 'invoice', entitasId: inv.id, keterangan: `${inv.no_invoice} ${f.rupiah(inv.total)}` });
  req.flash('ok', `Invoice ${inv.no_invoice} terbit: ${f.rupiah(inv.total)}, jatuh tempo ${f.tanggal(inv.jatuh_tempo)}.`);
  res.redirect('/billing/' + r.id);
}));

router.get('/:id/statement', can('REKONSILIASI'), h(async (req, res) => {
  const r = await loadRek(req.params.id);
  const items = await db.many(
    `SELECT i.*, sa.no_sa, sa.koli_kirim, sa.koli_terima, t.tanggal, od.nama_penerima, o.no_po
       FROM rekonsiliasi_item i JOIN surat_angkut sa ON sa.id=i.sa_id JOIN trip_stop ts ON ts.id=sa.trip_stop_id JOIN trip t ON t.id=ts.trip_id
       JOIN order_drop od ON od.id=ts.order_drop_id JOIN orders o ON o.id=od.order_id
      WHERE i.rekonsiliasi_id=$1 AND i.status NOT IN ('dibatalkan') ORDER BY t.tanggal, sa.no_sa`, [r.id]);
  if (req.query.format === 'csv') {
    const esc = (v) => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`;
    const lines = [['No SA', 'Tanggal', 'Penerima', 'PO', 'Koli kirim', 'Koli terima', 'Nilai', 'Status'].join(',')]
      .concat(items.map((i) => [i.no_sa, i.tanggal, i.nama_penerima, i.no_po, i.koli_kirim, i.koli_terima, Number(i.nilai) + Number(i.koreksi || 0), i.status].map(esc).join(',')));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${r.no_rek}.csv"`);
    return res.send('﻿' + lines.join('\n'));
  }
  res.render('billing/statement', { title: 'Statement ' + r.no_rek, r, items });
}));

module.exports = router;
