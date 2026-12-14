// Pesan WhatsApp masuk dari pengemudi (diteruskan gateway / WA Listener ke /webhook/whatsapp).
//  - "SIAP" / "ok" / "ya"      -> konfirmasi penugasan
//  - "TIBA" / "TIBA 2"         -> catat tiba di drop berikutnya / drop nomor 2
//  - kirim Lokasi (share loc)  -> catat tiba di drop terdekat bila dalam radius WA_TIBA_RADIUS_M
// Balasan konfirmasi dikirim kembali ke pengemudi.
const db = require('../db');
const wa = require('../lib/whatsapp');
const f = require('../lib/format');
const audit = require('../lib/audit');
const tripSvc = require('./trip');
const upload = require('../lib/upload');

const RADIUS_M = () => Number(process.env.WA_TIBA_RADIUS_M || 500);

function meter(a, b) {
  const R = 6371000, rad = (x) => (Number(x) * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const jarakTeks = (m) => (m < 1000 ? `${Math.round(m)} m` : `${f.angka(m / 1000, 1)} km`);
const digits = (v) => String(v || '').replace(/\D/g, '').replace(/^62/, '0');

async function cariPengemudi({ dari, balasKe }) {
  if (dari) {
    const d = await db.one(`SELECT * FROM pengemudi WHERE regexp_replace(no_whatsapp, '\\D', '', 'g') = $1 LIMIT 1`, [digits(dari)]);
    if (d) return d;
  }
  if (balasKe) {
    return db.one(`SELECT p.* FROM notifikasi_wa n JOIN pengemudi p ON p.id=n.pengemudi_id WHERE n.pesan_id=$1`, [String(balasKe)]);
  }
  return null;
}

async function balas(drv, tripId, isi) {
  const n = await db.one(`INSERT INTO notifikasi_wa (trip_id, pengemudi_id, jenis, tujuan, isi) VALUES ($1,$2,'info',$3,$4) RETURNING id`,
    [tripId, drv.id, drv.no_whatsapp, isi]);
  try {
    const r = await wa.send(drv.no_whatsapp, isi);
    await db.query("UPDATE notifikasi_wa SET status='terkirim', waktu_kirim=now(), pesan_id=$2 WHERE id=$1", [n.id, r.id]);
  } catch (e) {
    await db.query("UPDATE notifikasi_wa SET status='gagal', balasan=$2 WHERE id=$1", [n.id, e.message.slice(0, 255)]);
  }
}

async function tiba(drv, { nomor, lokasi }) {
  const trip = await db.one(
    `SELECT t.id, t.no_trip FROM trip t WHERE t.pengemudi_id=$1 AND t.status='berangkat' ORDER BY t.berangkat_at DESC NULLS LAST LIMIT 1`, [drv.id]);
  if (!trip) {
    // jelaskan kenapa: trip belum berangkat (gate out belum dicatat) atau sudah kembali
    const lain = await db.one(
      `SELECT id, no_trip, tanggal, status FROM trip WHERE pengemudi_id=$1 AND status IN ('teralokasi','direncanakan','kembali')
        AND tanggal >= CURRENT_DATE - 1 ORDER BY (status='teralokasi') DESC, tanggal, id LIMIT 1`, [drv.id]);
    if (lain && lain.status === 'teralokasi') {
      return { trip: lain, pesan: `Trip ${lain.no_trip} (${f.tanggal(lain.tanggal)}) belum tercatat berangkat. TIBA baru bisa dipakai setelah dispatcher mencatat unit keluar pool (gate out).` };
    }
    if (lain && lain.status === 'kembali') return { trip: lain, pesan: `Trip ${lain.no_trip} sudah tercatat kembali ke pool.` };
    return { trip: null, pesan: 'Tidak ada trip yang sedang jalan atas nama Anda. Hubungi dispatcher bila ini keliru.' };
  }
  const stops = await db.many(
    `SELECT ts.id, ts.urutan, ts.status, ts.tiba, od.nama_penerima, od.alamat, od.lat, od.lng, od.jendela_selesai, od.koli
       FROM trip_stop ts JOIN order_drop od ON od.id=ts.order_drop_id WHERE ts.trip_id=$1 ORDER BY ts.urutan`, [trip.id]);
  const terbuka = stops.filter((s) => ['menunggu', 'berikutnya'].includes(s.status));
  const daftar = () => terbuka.map((s) => `${s.urutan}. ${s.nama_penerima}${s.tiba ? ' (sudah tiba)' : ''}`).join('\n');
  if (!terbuka.length) return { trip, pesan: `Semua drop ${trip.no_trip} sudah selesai. Silakan kembali ke pool.` };

  let stop, via = 'wa';
  if (nomor) {
    stop = stops.find((s) => s.urutan === nomor);
    if (!stop) return { trip, pesan: `Drop nomor ${nomor} tidak ada di ${trip.no_trip}. Drop yang belum selesai:\n${daftar()}` };
    if (!terbuka.includes(stop)) return { trip, pesan: `Drop ${nomor} (${stop.nama_penerima}) sudah selesai.` };
  } else if (lokasi) {
    via = 'lokasi_wa';
    const kandidat = terbuka.filter((s) => s.lat !== null && s.lng !== null && !s.tiba)
      .map((s) => ({ s, m: meter(lokasi, { lat: Number(s.lat), lng: Number(s.lng) }) })).sort((a, b) => a.m - b.m);
    if (!kandidat.length) return { trip, pesan: `Lokasi diterima, tapi titik drop belum punya koordinat. Balas TIBA ${terbuka[0].urutan} bila sudah sampai.` };
    const dekat = kandidat[0];
    if (dekat.m > RADIUS_M()) {
      return { trip, pesan: `Lokasi Anda ±${jarakTeks(dekat.m)} dari ${dekat.s.nama_penerima} (drop ${dekat.s.urutan}), belum tercatat tiba. Kirim lokasi lagi saat sudah dekat, atau balas TIBA ${dekat.s.urutan}.` };
    }
    stop = dekat.s;
  } else {
    // "TIBA" tanpa nomor = drop yang sedang dituju; bila sudah tiba di sana, jangan lompat ke drop lain
    stop = terbuka.find((s) => s.status === 'berikutnya') || terbuka[0];
  }
  if (stop.tiba) {
    const lain = terbuka.find((s) => s.id !== stop.id && !s.tiba);
    return { trip, pesan: `Tiba di ${stop.nama_penerima} sudah tercatat pukul ${f.jam(stop.tiba)}.` + (lain ? `\nBila sudah sampai di drop lain, balas TIBA ${lain.urutan} (${lain.nama_penerima}).` : '') };
  }

  await db.tx((t) => tripSvc.markArrived(t, stop.id, via, lokasi));
  await audit.log(null, { aksi: 'ubah', modul: 'MONITORING', entitas: 'trip_stop', entitasId: stop.id,
    keterangan: `${trip.no_trip}: tiba di drop ${stop.urutan} ${stop.nama_penerima} via ${via === 'lokasi_wa' ? 'lokasi WhatsApp' : 'WhatsApp'} dari ${drv.nama}` });
  const jam = f.jam(new Date());
  const lanjut = terbuka.filter((s) => s.id !== stop.id && !s.tiba);
  return {
    trip,
    pesan: [`Tiba di ${stop.nama_penerima} (drop ${stop.urutan}) tercatat pukul ${jam}.`,
      'Setelah bongkar dan SA ditandatangani, kirim FOTO SA dengan keterangan (caption):',
      '', templatePod(stop.urutan, stop.koli), '',
      lanjut.length ? `Berikutnya: ${lanjut[0].urutan}. ${lanjut[0].nama_penerima}.` : 'Ini drop terakhir.'].join('\n')
  };
}

// ---------------------------------------------------------------- POD lewat WhatsApp
// Format (boleh sebagai caption foto SA, atau teks lalu foto menyusul dalam 60 menit):
//   POD 1
//   Koli: 20
//   Penerima: Ibu Wati (gudang)
//   Catatan: Tidak ada | Kurang | Rusak | Tolak sebagian | Salah kirim | Tolak semua
//   Keterangan: 2 dus penyok
const DRAFT_MENIT = 60;
const CATATAN = {
  'tidak ada': '', '-': '', 'tidak': '', 'aman': '', 'ok': '', 'baik': '', 'nihil': '',
  'kurang': 'kurang', 'rusak': 'rusak', 'tolak sebagian': 'tolak sebagian', 'ditolak sebagian': 'tolak sebagian',
  'salah kirim': 'salah kirim', 'tolak semua': 'tolak', 'ditolak': 'tolak', 'tolak': 'tolak', 'ditolak semua': 'tolak'
};

function templatePod(urutan, koli) {
  return [`POD ${urutan || ''}`.trim(), `Koli: ${koli ?? ''}`, 'Penerima: (nama & jabatan)', 'Catatan: Tidak ada', 'Keterangan: -'].join('\n');
}
function petunjukPod(urutan, koli) {
  return ['Format POD (kirim sebagai keterangan foto SA bertanda tangan):', '', templatePod(urutan, koli), '',
    'Catatan: Tidak ada / Kurang / Rusak / Tolak sebagian / Salah kirim / Tolak semua'].join('\n');
}

// null bila bukan pesan POD; {error} bila formatnya salah
function parsePod(teks) {
  const lines = String(teks || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const head = lines[0].match(/^pod\b\s*(?:drop\s*)?(\d{1,2})?\s*$/i);
  if (!head) return null;
  const out = { nomor: head[1] ? Number(head[1]) : null, koli: null, penerima: '', catatan: null, ket: '' };
  for (const l of lines.slice(1)) {
    const m = l.match(/^([a-z &]+?)\s*[:=]\s*(.*)$/i);
    if (!m) continue;
    const k = m[1].toLowerCase().replace(/\s+/g, ' ').trim(), v = m[2].trim();
    if (/^(koli|kilo|koli diterima|kilo diterima|jumlah|jumlah koli)$/.test(k)) out.koli = v;
    else if (/^(penerima|nama|nama penerima|nama & jabatan|nama & jabatan penerima|nama dan jabatan)$/.test(k)) out.penerima = v;
    else if (/^(catatan|jenis catatan|jenis)$/.test(k)) out.catatan = v;
    else if (/^(keterangan|ket)$/.test(k)) out.ket = v === '-' ? '' : v;
  }
  const err = [];
  const jenisKey = (out.catatan || 'tidak ada').toLowerCase().replace(/\s+/g, ' ');
  if (!(jenisKey in CATATAN)) err.push(`Catatan "${out.catatan}" tidak dikenal`);
  out.jenis = CATATAN[jenisKey] ?? '';
  const ditolak = out.jenis === 'tolak';
  if (out.koli === null || out.koli === '') { if (!ditolak) err.push('Koli belum diisi'); }
  else if (!/^\d{1,5}$/.test(out.koli)) err.push(`Koli "${out.koli}" harus angka`);
  out.koli = out.koli && /^\d+$/.test(out.koli) ? Number(out.koli) : 0;
  if (!out.penerima || out.penerima.startsWith('(')) err.push('Nama & jabatan penerima belum diisi');
  if (out.jenis && out.jenis !== 'tolak' && !out.ket) err.push('Keterangan wajib diisi bila ada catatan');
  if (err.length) out.error = err.join('; ');
  return out;
}

async function tripAktif(drv) {
  return db.one(`SELECT t.id, t.no_trip FROM trip t WHERE t.pengemudi_id=$1 AND t.status IN ('berangkat','kembali')
    ORDER BY (t.status='berangkat') DESC, t.berangkat_at DESC NULLS LAST LIMIT 1`, [drv.id]);
}

async function stopsTrip(tripId) {
  return db.many(`SELECT ts.id, ts.urutan, ts.status, ts.tiba, od.nama_penerima, od.koli, sa.no_sa, sa.koli_kirim
    FROM trip_stop ts JOIN order_drop od ON od.id=ts.order_drop_id LEFT JOIN surat_angkut sa ON sa.trip_stop_id=ts.id
    WHERE ts.trip_id=$1 ORDER BY ts.urutan`, [tripId]);
}

function simpanFoto(media) {
  let buf;
  try { buf = Buffer.from(String(media.data || ''), 'base64'); } catch (e) { return { error: 'Foto tidak bisa dibaca.' }; }
  if (buf.length > upload.MAX_MB * 1024 * 1024) return { error: `Foto lebih dari ${upload.MAX_MB} MB. Kirim ulang dengan ukuran lebih kecil.` };
  try {
    const [x] = upload.inspect([{ buffer: buf, size: buf.length, originalname: media.nama || 'sa.jpg' }], { images: true });
    return upload.save(x);
  } catch (e) { return { error: 'File yang dikirim bukan foto (JPG/PNG/WEBP). Kirim foto SA, bukan dokumen lain.' }; }
}

async function finalPod(drv, trip, stop, data, foto) {
  try {
    await db.tx(async (t) => {
      await tripSvc.recordPod(t, stop.id, {
        koliTerima: data.jenis === 'tolak' ? 0 : data.koli, penerima: data.penerima, catatan: data.ket || null,
        jenisCatatan: data.jenis === 'tolak' ? null : data.jenis || null, ditolak: data.jenis === 'tolak'
      });
      await t.query(`INSERT INTO pod_foto (trip_stop_id, sumber, nama_file, file_key, mime, ukuran, sha256, pengemudi_id)
        VALUES ($1,'wa',$2,$3,$4,$5,$6,$7)`, [stop.id, foto.nama_file, foto.file_key, foto.mime, foto.ukuran, foto.sha256, drv.id]);
      await t.query('DELETE FROM wa_pod_draft WHERE pengemudi_id=$1', [drv.id]);
    });
  } catch (e) {
    return `POD drop ${stop.urutan} belum tercatat: ${e.message}`;
  }
  await audit.log(null, { aksi: 'ubah', modul: 'MONITORING', entitas: 'trip_stop', entitasId: stop.id,
    keterangan: `${trip.no_trip}: POD drop ${stop.urutan} ${stop.nama_penerima} via WhatsApp dari ${drv.nama} (koli ${data.koli}, ${data.penerima}${data.jenis ? ', ' + data.jenis : ''})` });
  const sisa = (await stopsTrip(trip.id)).filter((s) => ['menunggu', 'berikutnya'].includes(s.status));
  const kirim = stop.koli_kirim ?? stop.koli;
  const ringkas = data.jenis === 'tolak' ? 'Barang DITOLAK seluruhnya.' : `${data.koli}/${kirim} koli diterima ${data.penerima}.`;
  return [`POD drop ${stop.urutan} ${stop.nama_penerima} tercatat. ${ringkas}`,
    data.jenis && data.jenis !== 'tolak' ? `Catatan: ${data.jenis} · ${data.ket}. Berita acara dibuat otomatis.` : (data.koli !== kirim && data.jenis !== 'tolak' ? 'Jumlah koli berbeda dari SA, berita acara dibuat otomatis.' : null),
    'Foto SA tersimpan. Bawa SA asli kembali ke pool.',
    sisa.length ? `Berikutnya: ${sisa[0].urutan}. ${sisa[0].nama_penerima}.` : 'Semua drop selesai. Silakan kembali ke pool.'].filter(Boolean).join('\n');
}

async function pod(drv, { data, media }) {
  const trip = await tripAktif(drv);
  if (!trip) return { trip: null, pesan: 'Tidak ada trip yang sedang jalan atas nama Anda, POD belum bisa dicatat. Hubungi dispatcher bila ini keliru.' };
  const stops = await stopsTrip(trip.id);
  const terbuka = stops.filter((s) => ['menunggu', 'berikutnya'].includes(s.status));
  if (!terbuka.length) return { trip, pesan: `Semua drop ${trip.no_trip} sudah ada POD-nya.` };
  const draft = await db.one(`SELECT * FROM wa_pod_draft WHERE pengemudi_id=$1 AND diperbarui_at > now() - interval '${DRAFT_MENIT} minutes'`, [drv.id]);

  // foto yang baru masuk
  let foto = null;
  if (media) {
    foto = simpanFoto(media);
    if (foto.error) return { trip, pesan: foto.error };
  }

  // data POD: dari pesan ini, atau dari draft sebelumnya
  if (data && data.error) {
    if (foto) await simpanDraft(drv, draft, { foto });
    const st = (data.nomor && stops.find((s) => s.urutan === data.nomor)) || terbuka.find((s) => s.status === 'berikutnya') || terbuka[0];
    return { trip, pesan: `POD belum tercatat: ${data.error}.${foto ? ' Foto SA sudah diterima, cukup kirim ulang datanya.' : ''}\n\n${petunjukPod(st.urutan, st.koli_kirim ?? st.koli)}` };
  }
  const pakaiData = data || (draft && draft.data);
  const pakaiFoto = foto || (draft && draft.foto);
  // tentukan drop
  const nomor = pakaiData ? pakaiData.nomor : null;
  let stop = nomor ? stops.find((s) => s.urutan === nomor)
    : (draft && draft.trip_stop_id ? stops.find((s) => s.id === Number(draft.trip_stop_id)) : null) || terbuka.find((s) => s.status === 'berikutnya') || terbuka[0];
  if (!stop) return { trip, pesan: `Drop nomor ${nomor} tidak ada di ${trip.no_trip}.` };
  if (!terbuka.includes(stop)) return { trip, pesan: `Drop ${stop.urutan} (${stop.nama_penerima}) sudah ada POD-nya.` };
  if (pakaiData && pakaiData.koli > (stop.koli_kirim ?? stop.koli) && pakaiData.jenis !== 'tolak') {
    return { trip, pesan: `Koli diterima (${pakaiData.koli}) lebih banyak dari koli di SA (${stop.koli_kirim ?? stop.koli}). Periksa lagi lalu kirim ulang.` };
  }

  if (pakaiData && pakaiFoto) return { trip, pesan: await finalPod(drv, trip, stop, pakaiData, pakaiFoto) };
  if (pakaiData) {
    await simpanDraft(drv, draft, { stopId: stop.id, data: pakaiData });
    return { trip, pesan: `Data POD drop ${stop.urutan} ${stop.nama_penerima} diterima. Sekarang kirim FOTO SA yang sudah ditandatangani (dalam ${DRAFT_MENIT} menit).` };
  }
  await simpanDraft(drv, draft, { stopId: stop.id, foto: pakaiFoto });
  return { trip, pesan: `Foto SA untuk drop ${stop.urutan} ${stop.nama_penerima} diterima. Sekarang kirim data POD-nya:\n\n${templatePod(stop.urutan, stop.koli_kirim ?? stop.koli)}` };
}

async function simpanDraft(drv, lama, { stopId, data, foto }) {
  if (foto && lama && lama.foto && lama.foto.file_key !== foto.file_key) upload.remove(lama.foto.file_key);
  await db.query(`INSERT INTO wa_pod_draft (pengemudi_id, trip_stop_id, data, foto, diperbarui_at) VALUES ($1,$2,$3,$4,now())
    ON CONFLICT (pengemudi_id) DO UPDATE SET trip_stop_id=COALESCE($2, wa_pod_draft.trip_stop_id),
      data=COALESCE($3, CASE WHEN wa_pod_draft.diperbarui_at > now() - interval '${DRAFT_MENIT} minutes' THEN wa_pod_draft.data END),
      foto=COALESCE($4, CASE WHEN wa_pod_draft.diperbarui_at > now() - interval '${DRAFT_MENIT} minutes' THEN wa_pod_draft.foto END),
      diperbarui_at=now()`,
  [drv.id, stopId || null, data ? JSON.stringify(data) : null, foto ? JSON.stringify(foto) : null]);
}

// Kembalikan true bila pesan ditangani di sini
async function handle({ dari, balasan, lokasi, balasKe, media }) {
  const teks = String(balasan || '').trim();
  const adaFoto = media && media.data && /^image\//.test(media.mime || '');
  const dataPod = parsePod(teks);
  if (dataPod || adaFoto || /^(format|bantuan|help)\b/i.test(teks)) {
    const drv = await cariPengemudi({ dari, balasKe });
    if (!drv) return true;
    if (!dataPod && !adaFoto) {
      const trip = await tripAktif(drv);
      const st = trip ? (await stopsTrip(trip.id)).find((s) => ['berikutnya', 'menunggu'].includes(s.status)) : null;
      await balas(drv, trip ? trip.id : null, ['Perintah WhatsApp pengemudi:', '• SIAP — konfirmasi penugasan', '• TIBA / TIBA 2 — sampai di drop', '• Kirim Lokasi — tiba otomatis bila dekat drop', '', petunjukPod(st ? st.urutan : 1, st ? st.koli_kirim ?? st.koli : '')].join('\n'));
      return true;
    }
    const r = await pod(drv, { data: dataPod, media: adaFoto ? media : null });
    await balas(drv, r.trip ? r.trip.id : null, r.pesan);
    return true;
  }
  const m = teks.match(/^tiba\b\s*(?:drop\s*)?(\d{1,2})?/i);
  const adaLokasi = lokasi && isFinite(Number(lokasi.lat)) && isFinite(Number(lokasi.lng));
  if (!m && !adaLokasi) return false;
  const drv = await cariPengemudi({ dari, balasKe });
  if (!drv) return true; // nomor tidak dikenal: abaikan tanpa membalas
  const r = await tiba(drv, { nomor: m && m[1] ? Number(m[1]) : null, lokasi: adaLokasi ? { lat: Number(lokasi.lat), lng: Number(lokasi.lng) } : null });
  await balas(drv, r.trip ? r.trip.id : null, r.pesan);
  return true;
}

module.exports = { handle, meter, parsePod };
