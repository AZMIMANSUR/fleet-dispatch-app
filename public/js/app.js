// Perilaku kecil tanpa inline script (CSP)
document.addEventListener('change', function (e) {
  var el = e.target;
  if (el.matches('[data-autosubmit]')) el.form.submit();
  if (el.matches('[data-checkall]')) {
    document.querySelectorAll('input[name="' + el.getAttribute('data-checkall') + '"]').forEach(function (c) {
      if (!c.disabled) c.checked = el.checked;
    });
  }
});
document.addEventListener('submit', function (e) {
  var msg = e.target.getAttribute('data-confirm') || (e.submitter && e.submitter.getAttribute('data-confirm'));
  if (msg && !window.confirm(msg)) e.preventDefault();
});
document.addEventListener('click', function (e) {
  var row = e.target.closest('tr[data-href]');
  if (row && !e.target.closest('a,button,input,select,label')) window.location = row.getAttribute('data-href');
});
document.addEventListener('click', function (e) {
  if (e.target.closest('[data-print]')) window.print();
});

// Kolom wajib: tampilkan pesan di bawah kolom (bukan tanda bintang / balon bawaan browser)
(function () {
  function labelText(el) {
    var lab = el.closest('label');
    if (!lab) return 'Kolom ini';
    var t = '';
    lab.childNodes.forEach(function (n) { if (n.nodeType === 3) t += n.textContent; });
    t = t.replace(/\s+/g, ' ').trim();
    return t || 'Kolom ini';
  }
  function message(el) {
    var v = el.validity;
    var name = labelText(el);
    if (v.valueMissing) return el.tagName === 'SELECT' ? 'Pilih ' + name.toLowerCase() + '.' : name + ' wajib diisi.';
    if (v.tooShort) return name + ' minimal ' + el.getAttribute('minlength') + ' karakter.';
    if (v.typeMismatch && el.type === 'email') return 'Format email tidak valid.';
    if (v.patternMismatch) return name + ' tidak sesuai format.';
    return el.validationMessage;
  }
  function clear(el) {
    el.classList.remove('bad-field');
    var lab = el.closest('label');
    var e = lab && lab.querySelector('.err[data-for]');
    if (e) e.remove();
  }
  document.addEventListener('invalid', function (e) {
    var el = e.target;
    e.preventDefault();
    clear(el);
    el.classList.add('bad-field');
    var span = document.createElement('span');
    span.className = 'err';
    span.setAttribute('data-for', '');
    span.setAttribute('role', 'alert');
    span.textContent = message(el);
    (el.closest('label') || el.parentNode).appendChild(span);
    var form = el.form;
    if (form && !form.querySelector('.form-alert')) {
      var n = form.querySelectorAll(':invalid').length;
      var a = document.createElement('div');
      a.className = 'note bad form-alert';
      a.setAttribute('role', 'alert');
      a.textContent = 'Data belum bisa disimpan. Lengkapi ' + n + ' kolom yang ditandai.';
      form.insertBefore(a, form.firstElementChild && form.firstElementChild.type === 'hidden' ? form.firstElementChild.nextSibling : form.firstChild);
      a.scrollIntoView({ block: 'nearest' });
    }
  }, true);
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (el.classList && el.classList.contains('bad-field') && el.checkValidity()) {
      clear(el);
      var form = el.form;
      if (form && !form.querySelector('.bad-field')) { var a = form.querySelector('.form-alert'); if (a) a.remove(); }
    }
  });
  document.addEventListener('change', function (e) {
    var el = e.target;
    if (el.tagName === 'SELECT' && el.classList.contains('bad-field') && el.checkValidity()) clear(el);
  });
  document.addEventListener('submit', function (e) {
    var a = e.target.querySelector('.form-alert'); if (a) a.remove();
  }, true);
})();

// Tampilkan kolom bergantung pilihan lain, mis. Kontrak hanya untuk order dedicated
(function () {
  function sync(sel) {
    var key = sel.getAttribute('data-toggle-target');
    document.querySelectorAll('[data-toggle="' + key + '"]').forEach(function (box) {
      var show = sel.value === box.getAttribute('data-when');
      var disableMode = box.getAttribute('data-mode') === 'disable';
      if (!disableMode) box.hidden = !show;
      box.querySelectorAll('input,select,textarea').forEach(function (el) {
        el.required = show;
        if (disableMode) el.disabled = !show;
        if (el.tagName === 'SELECT' && el.options[0] && el.options[0].value === '') el.options[0].text = show ? 'Pilih kontrak' : '— hanya untuk dedicated';
        if (!show) { el.value = ''; el.classList.remove('bad-field'); var e = box.querySelector('.err[data-for]'); if (e) e.remove(); }
      });
    });
  }
  document.addEventListener('change', function (e) {
    var el = e.target;
    if (el.matches('[data-toggle-target]')) sync(el);
    // kontrak dipilih -> pelanggan ikut kontrak
    if (el.name === 'kontrak_id' && el.form) {
      var opt = el.selectedOptions[0];
      var p = opt && opt.getAttribute('data-pelanggan');
      if (p && el.form.elements.pelanggan_id) el.form.elements.pelanggan_id.value = p;
      var pl = opt && opt.getAttribute('data-pool');
      if (pl && el.form.elements.pool_id) el.form.elements.pool_id.value = pl;
    }
  });
  document.querySelectorAll('[data-toggle-target]').forEach(sync);
})();

// Unggah bukti: daftar file terpilih (thumbnail, bisa dilihat di popup dan dihapus sebelum disimpan)
(function () {
  var urls = new WeakMap();
  function render(input) {
    var pick = input.closest('.file-pick');
    if (!pick) return;
    var list = pick.parentNode.querySelector('.picked-list[data-for="' + input.name + '"]');
    if (!list) {
      list = document.createElement('ul');
      list.className = 'bukti-list picked-list';
      list.setAttribute('data-for', input.name);
      pick.parentNode.insertBefore(list, pick);
    }
    (urls.get(input) || []).forEach(function (u) { URL.revokeObjectURL(u); });
    var made = [];
    list.innerHTML = '';
    Array.prototype.forEach.call(input.files, function (f, i) {
      var url = URL.createObjectURL(f); made.push(url);
      var isImg = /^image\//.test(f.type), isPdf = f.type === 'application/pdf';
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.className = 'bukti-thumb'; a.href = url; a.title = 'Lihat ' + f.name;
      if (isImg || isPdf) { a.setAttribute('data-lightbox', ''); a.setAttribute('data-title', f.name); a.setAttribute('data-kind', isPdf ? 'pdf' : 'img'); a.setAttribute('data-local', ''); }
      if (isImg) { var im = document.createElement('img'); im.src = url; im.alt = ''; a.appendChild(im); }
      else { var sp = document.createElement('span'); sp.textContent = isPdf ? 'PDF' : '?'; a.appendChild(sp); }
      var meta = document.createElement('span'); meta.className = 'bukti-meta';
      var nm = document.createElement('a'); nm.href = url; nm.textContent = f.name;
      if (a.hasAttribute('data-lightbox')) { nm.setAttribute('data-lightbox', ''); nm.setAttribute('data-title', f.name); nm.setAttribute('data-kind', a.getAttribute('data-kind')); nm.setAttribute('data-local', ''); }
      var sub = document.createElement('span'); sub.className = 'sub';
      sub.textContent = Math.max(1, Math.round(f.size / 1024)) + ' KB · belum disimpan';
      meta.appendChild(nm); meta.appendChild(sub);
      var x = document.createElement('button'); x.type = 'button'; x.className = 'linkbtn'; x.textContent = 'Batal';
      x.setAttribute('aria-label', 'Batalkan ' + f.name);
      x.addEventListener('click', function () { removeAt(input, i); });
      li.className = 'pending'; li.appendChild(a); li.appendChild(meta); li.appendChild(x);
      list.appendChild(li);
    });
    urls.set(input, made);
    pick.querySelector('span').textContent = input.files.length ? '+ Tambah file' : '+ Unggah foto / PDF';
    var form = input.form, sb = form && form.querySelector('.pick-submit');
    if (sb && input.hasAttribute('data-autoshow-submit')) sb.hidden = !input.files.length;
  }
  function removeAt(input, idx) {
    var dt = new DataTransfer();
    Array.prototype.forEach.call(input.files, function (f, i) { if (i !== idx) dt.items.add(f); });
    input.files = dt.files;
    check(input); render(input);
  }
  function check(el) {
    var max = Number(el.getAttribute('data-maxmb') || 0) * 1024 * 1024;
    var big = Array.prototype.filter.call(el.files, function (f) { return max && f.size > max; });
    el.setCustomValidity(big.length ? 'File ' + big[0].name + ' lebih dari ' + el.getAttribute('data-maxmb') + ' MB.' : '');
    if (big.length) el.reportValidity();
    else if (el.classList.contains('bad-field')) {
      el.classList.remove('bad-field');
      var er = el.closest('label') && el.closest('label').querySelector('.err[data-for]'); if (er) er.remove();
    }
  }
  // pilihan baru ditambahkan ke file yang sudah dipilih, bukan menggantikannya
  var prev = new WeakMap();
  document.addEventListener('click', function (e) {
    var el = e.target;
    if (el.matches && el.matches('.file-pick input[type=file]')) prev.set(el, Array.prototype.slice.call(el.files));
  }, true);
  document.addEventListener('change', function (e) {
    var el = e.target;
    if (!el.matches || !el.matches('input[type=file]')) return;
    var old = prev.get(el) || [];
    if (old.length && el.multiple) {
      var dt = new DataTransfer(), seen = {};
      old.concat(Array.prototype.slice.call(el.files)).forEach(function (f) {
        var k = f.name + '|' + f.size + '|' + f.lastModified; if (!seen[k]) { seen[k] = 1; dt.items.add(f); }
      });
      el.files = dt.files;
    }
    prev.delete(el);
    check(el); render(el);
  });
})();

// Popup pratinjau bukti: gambar dan PDF, termasuk file yang baru dipilih
(function () {
  var dlg, stage, cap, count, openLink, dlLink, items = [], idx = 0;
  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'lightbox';
    dlg.setAttribute('aria-label', 'Pratinjau bukti');
    dlg.innerHTML =
      '<div class="lb-bar"><span class="lb-cap"></span><span class="lb-count"></span>' +
      '<a class="lb-open" target="_blank" rel="noopener">Buka di tab baru</a><a class="lb-dl">Unduh</a>' +
      '<button type="button" class="lb-x" aria-label="Tutup">×</button></div>' +
      '<div class="lb-stage"><button type="button" class="lb-nav lb-prev" aria-label="Sebelumnya">‹</button>' +
      '<div class="lb-view"></div><button type="button" class="lb-nav lb-next" aria-label="Berikutnya">›</button></div>';
    document.body.appendChild(dlg);
    stage = dlg.querySelector('.lb-view'); cap = dlg.querySelector('.lb-cap'); count = dlg.querySelector('.lb-count');
    openLink = dlg.querySelector('.lb-open'); dlLink = dlg.querySelector('.lb-dl');
    dlg.querySelector('.lb-x').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('.lb-prev').addEventListener('click', function () { show(idx - 1); });
    dlg.querySelector('.lb-next').addEventListener('click', function () { show(idx + 1); });
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg || e.target.classList.contains('lb-stage') || e.target.classList.contains('lb-view')) dlg.close();
    });
    dlg.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') show(idx - 1);
      if (e.key === 'ArrowRight') show(idx + 1);
    });
    dlg.addEventListener('close', function () { stage.innerHTML = ''; });
  }
  function show(i) {
    if (!items.length) return;
    idx = (i + items.length) % items.length;
    var a = items[idx], url = a.getAttribute('href'), title = a.getAttribute('data-title') || '';
    var local = a.hasAttribute('data-local');
    stage.innerHTML = '';
    if (a.getAttribute('data-kind') === 'pdf') {
      var fr = document.createElement('iframe'); fr.src = url; fr.title = title; stage.appendChild(fr);
      dlg.classList.add('is-pdf');
    } else {
      var im = document.createElement('img'); im.src = url; im.alt = title; stage.appendChild(im);
      dlg.classList.remove('is-pdf');
    }
    cap.textContent = title + (local ? ' (belum disimpan)' : '');
    count.textContent = items.length > 1 ? (idx + 1) + ' / ' + items.length : '';
    openLink.href = url;
    if (local) { dlLink.href = url; dlLink.setAttribute('download', title); }
    else { dlLink.href = url + '?unduh=1'; dlLink.removeAttribute('download'); }
    dlg.classList.toggle('single', items.length < 2);
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[data-lightbox]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (!dlg) build();
    // bukti dalam kelompok yang sama (satu pos / satu bagian), satu entri per file
    var scope = a.closest('td, form, section') || document;
    var seen = {};
    items = Array.prototype.filter.call(scope.querySelectorAll('a[data-lightbox]'), function (x) {
      var h = x.getAttribute('href'); if (seen[h]) return false; seen[h] = 1; return true;
    });
    var at = items.findIndex(function (x) { return x.getAttribute('href') === a.getAttribute('href'); });
    show(at < 0 ? 0 : at);
    dlg.showModal();
  });
})();

// Monitoring: drawer detail trip, muat ulang otomatis, notifikasi exception baru
(function () {
  var board = document.getElementById('board');
  if (!board) return;
  var drawer = document.getElementById('tripDrawer');
  var body = drawer.querySelector('.drawer-body');
  var bar = document.getElementById('monRefresh');
  var toast = document.getElementById('monToast');
  var interval = Number(bar.getAttribute('data-interval') || 60) * 1000;
  var paused = false, timer = null, toastTimer = null;
  try { paused = localStorage.getItem('mon.paused') === '1'; } catch (e) {}

  function openDrawer(id) {
    var tpl = document.getElementById('drawer-' + id);
    if (!tpl) return;
    body.innerHTML = '';
    body.appendChild(tpl.content.cloneNode(true));
    drawer.setAttribute('data-trip', id);
    drawer.showModal();
  }
  board.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-drawer-open]');
    if (btn) { openDrawer(btn.getAttribute('data-drawer-open')); return; }
    if (e.target.closest('a,button,input,select,textarea,label,form,.mt-exc')) return;
    var row = e.target.closest('[data-drawer]');
    if (row) openDrawer(row.getAttribute('data-drawer'));
  });
  board.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.matches('[data-drawer]')) openDrawer(e.target.getAttribute('data-drawer'));
  });
  drawer.addEventListener('click', function (e) {
    if (e.target === drawer || e.target.closest('[data-drawer-close]')) drawer.close();
  });

  function showToast(html) {
    toast.innerHTML = html; toast.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { toast.hidden = true; }, 8000);
  }
  function busy() {
    if (drawer.open) return true;
    var a = document.activeElement;
    return a && board.contains(a) && a.matches('input,select,textarea') && (a.value || '').trim() !== '';
  }
  function refresh(force) {
    if (!force && (paused || busy() || document.hidden)) return;
    var cur = board.querySelector('.mon-board');
    var before = (cur && cur.getAttribute('data-exc') || '').split(',').filter(Boolean);
    bar.classList.add('loading');
    var f = board.getAttribute('data-filter');
    fetch('/monitoring?partial=1' + (f && f !== 'semua' ? '&f=' + encodeURIComponent(f) : ''), { credentials: 'same-origin', headers: { Accept: 'text/html' } })
      .then(function (r) { if (!r.ok || r.redirected) throw new Error('status ' + r.status); return r.text(); })
      .then(function (html) {
        board.innerHTML = html;
        var nb = board.querySelector('.mon-board');
        bar.querySelector('[data-updated]').textContent = nb.getAttribute('data-updated');
        var after = nb.getAttribute('data-exc').split(',').filter(Boolean);
        var baru = after.filter(function (x) { return before.indexOf(x) < 0; });
        if (baru.length && before.length + after.length) showToast('<b>' + baru.length + ' exception baru.</b> <a href="/monitoring?f=exception">Lihat</a>');
      })
      .catch(function () { showToast('Gagal memuat data terbaru. Coba lagi sebentar.'); })
      .then(function () { bar.classList.remove('loading'); });
  }
  function setPaused(p) {
    paused = p;
    try { localStorage.setItem('mon.paused', p ? '1' : '0'); } catch (e) {}
    var b = bar.querySelector('[data-refresh-toggle]');
    b.textContent = p ? 'Lanjutkan otomatis' : 'Jeda otomatis';
    b.setAttribute('aria-pressed', p ? 'true' : 'false');
    bar.classList.toggle('paused', p);
  }
  bar.querySelector('[data-refresh-now]').addEventListener('click', function () { refresh(true); });
  bar.querySelector('[data-refresh-toggle]').addEventListener('click', function () { setPaused(!paused); });
  setPaused(paused);
  timer = setInterval(refresh, interval);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
})();

// Isi POD: buka/tutup form di bawah baris drop (satu form terbuka dalam satu waktu)
document.addEventListener('click', function (e) {
  var btn = e.target.closest && e.target.closest('[data-pod-toggle]');
  if (!btn) return;
  var row = document.getElementById(btn.getAttribute('data-pod-toggle'));
  if (!row) return;
  var open = row.hidden;
  document.querySelectorAll('tr.pod-row').forEach(function (r) {
    if (r !== row && !r.hidden) {
      r.hidden = true;
      if (r.previousElementSibling) r.previousElementSibling.classList.remove('pod-open');
      document.querySelectorAll('[data-pod-toggle="' + r.id + '"]').forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
    }
  });
  row.hidden = !open;
  if (row.previousElementSibling) row.previousElementSibling.classList.toggle('pod-open', open);
  document.querySelectorAll('[data-pod-toggle="' + row.id + '"]').forEach(function (b) { b.setAttribute('aria-expanded', open ? 'true' : 'false'); });
  if (open) {
    var f = row.querySelector('input[name=penerima]');
    if (f) f.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
});

// Form kontrak: tambah, hapus, dan urutkan drop point standar
(function () {
  var body = document.querySelector('[data-kd-body]');
  if (!body) return;
  var tpl = document.getElementById('kd-template');
  var empty = document.querySelector('[data-kd-empty]');
  function renumber() {
    var rows = body.querySelectorAll('.kd-row');
    rows.forEach(function (r, i) {
      r.querySelector('.kd-no').textContent = i + 1;
      r.querySelector('[data-kd-move="-1"]').disabled = i === 0;
      r.querySelector('[data-kd-move="1"]').disabled = i === rows.length - 1;
    });
    if (empty) empty.hidden = rows.length > 0;
  }
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t.closest('[data-kd-add]')) {
      var row = tpl.content.firstElementChild.cloneNode(true);
      row.classList.add('kd-new');
      body.appendChild(row);
      renumber();
      row.querySelector('input[name=kd_nama]').focus();
      return;
    }
    var row2 = t.closest('.kd-row');
    if (!row2 || !body.contains(row2)) return;
    if (t.closest('[data-kd-del]')) {
      var nama = row2.querySelector('input[name=kd_nama]').value.trim();
      if (nama && !window.confirm('Hapus drop point ' + nama + '?')) return;
      row2.remove(); renumber(); return;
    }
    var mv = t.closest('[data-kd-move]');
    if (mv) {
      var dir = Number(mv.getAttribute('data-kd-move'));
      var other = dir < 0 ? row2.previousElementSibling : row2.nextElementSibling;
      if (other) { if (dir < 0) body.insertBefore(row2, other); else body.insertBefore(other, row2); }
      renumber(); mv.focus();
    }
  });
  renumber();
})();

// Tab: [data-tabs] berisi [role=tab] dan [role=tabpanel]; tanpa JS semua panel tampil
document.documentElement.classList.add('js');
(function () {
  document.querySelectorAll('[data-tabs]').forEach(function (root) {
    var tabs = Array.prototype.slice.call(root.querySelectorAll('[role=tab]'));
    function panelOf(t) { return document.getElementById(t.getAttribute('aria-controls')); }
    function show(t, focus) {
      tabs.forEach(function (x) {
        var on = x === t;
        x.setAttribute('aria-selected', on ? 'true' : 'false');
        x.tabIndex = on ? 0 : -1;
        var p = panelOf(x); if (on) p.removeAttribute('data-hidden'); else p.setAttribute('data-hidden', '');
      });
      if (focus) t.focus();
      var keep = root.querySelector('input[name=_tab]'); if (keep) keep.value = t.getAttribute('aria-controls');
      try { history.replaceState(null, '', '#' + t.getAttribute('aria-controls')); } catch (e) {}
    }
    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { show(t); });
      t.addEventListener('keydown', function (e) {
        var n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
        if (n === undefined) return;
        e.preventDefault();
        show(tabs[(n + tabs.length) % tabs.length], true);
      });
    });
    // buka tab dari alamat (#kb-2), atau tab yang berisi isian bermasalah
    var fromHash = tabs.filter(function (t) { return '#' + t.getAttribute('aria-controls') === location.hash; })[0];
    if (fromHash) show(fromHash);
    root.addEventListener('invalid', function (e) {
      var p = e.target.closest('[role=tabpanel]');
      var t = p && tabs.filter(function (x) { return panelOf(x) === p; })[0];
      if (t && p.hasAttribute('data-hidden') && !root.querySelector('[role=tabpanel]:not([data-hidden]) :invalid')) show(t);
      if (t) t.querySelector('.tab-dot').hidden = false, t.querySelector('.tab-dot').classList.add('bad');
    }, true);
    // tandai tab yang punya perubahan belum disimpan
    function dirty(el) { return el.tagName === 'SELECT' ? !el.options[el.selectedIndex].defaultSelected : el.value !== el.defaultValue; }
    root.addEventListener('input', update); root.addEventListener('change', update);
    function update() {
      var n = 0;
      tabs.forEach(function (t) {
        var d = Array.prototype.some.call(panelOf(t).querySelectorAll('input,select'), dirty);
        var dot = t.querySelector('.tab-dot'); dot.hidden = !d; dot.classList.remove('bad');
        if (d) n++;
      });
      var st = root.querySelector('[data-tabs-status]');
      if (st) st.textContent = n ? 'Ada perubahan di ' + n + ' tab, belum disimpan.' : 'Semua tab disimpan sekaligus.';
    }
  });
})();
