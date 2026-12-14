(function () {
  var $ = function (id) { return document.getElementById(id); };
  var LABEL = { memulai: ['Memulai…', ''], menunggu_qr: ['Menunggu scan QR', 'warn'], menyambung: ['Menyambung…', 'warn'], tersambung: ['Tersambung', 'ok'], terputus: ['Terputus', 'bad'] };
  var jam = function (d) { return new Date(d).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
  var tgl = function (d) { return new Date(d).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }); };
  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); });
  }
  function render(s) {
    var l = LABEL[s.state] || [s.state, ''];
    var chip = $('chip'); chip.textContent = l[0]; chip.className = 'chip ' + l[1];
    $('simNote').hidden = !s.simulasi;
    document.querySelectorAll('[data-sim]').forEach(function (e) { e.hidden = !s.simulasi; });
    $('qrCard').hidden = s.state !== 'menunggu_qr';
    if (s.qr && $('qr').getAttribute('src') !== s.qr) $('qr').src = s.qr;
    $('okCard').hidden = !s.tersambung;
    $('downCard').hidden = s.state !== 'terputus';
    $('downErr').textContent = s.error || '';
    $('nomor').textContent = s.nomor ? '+' + s.nomor : '—';
    $('sejak').textContent = tgl(s.sejak);
    $('sTerkirim').textContent = s.statistik.terkirim; $('sGagal').textContent = s.statistik.gagal_kirim; $('sMasuk').textContent = s.statistik.masuk;
    $('wUrl').textContent = s.webhook.url; $('wOk').textContent = s.webhook.terkirim; $('wQ').textContent = s.webhook.antrean; $('wGagal').textContent = s.webhook.gagal;
    $('wErr').hidden = !s.webhook.error_terakhir; $('wErr').textContent = s.webhook.error_terakhir || '';
    var log = $('log'); log.innerHTML = '';
    (s.aktivitas.length ? s.aktivitas : []).forEach(function (a) {
      var li = document.createElement('li');
      [jam(a.at), a.jenis, a.teks].forEach(function (t, i) { var sp = document.createElement('span'); sp.textContent = t; if (i === 1) sp.className = 'j j-' + a.jenis; li.appendChild(sp); });
      log.appendChild(li);
    });
    if (!s.aktivitas.length) log.innerHTML = '<li class="muted">Belum ada aktivitas.</li>';
  }
  function poll() {
    fetch('/api/status', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(render)
      .catch(function () { $('chip').textContent = 'Listener tidak menjawab'; $('chip').className = 'chip bad'; });
  }
  $('uji').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, m = $('ujiMsg');
    m.className = 'msg'; m.textContent = 'Mengirim…';
    post('/api/uji', { to: f.to.value, message: f.message.value || undefined })
      .then(function () { m.className = 'msg ok'; m.textContent = 'Terkirim.'; poll(); })
      .catch(function (err) { m.className = 'msg bad'; m.textContent = 'Gagal: ' + err.message; });
  });
  $('logout').addEventListener('click', function () {
    if (!window.confirm('Keluarkan nomor ini dari listener? Armada tidak bisa mengirim WhatsApp sampai QR di-scan lagi.')) return;
    post('/api/logout').then(poll);
  });
  $('simScan').addEventListener('click', function () { post('/api/simulasi/scan').then(poll); });
  $('simIn').addEventListener('submit', function (e) {
    e.preventDefault();
    post('/api/simulasi/masuk', { dari: e.target.dari.value, teks: e.target.teks.value }).then(poll);
  });
  poll(); setInterval(poll, 3000);
})();
