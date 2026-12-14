// Grafik SVG kecil yang dirender di server (tanpa library & tanpa JavaScript di browser).
// Warna memakai class CSS supaya mengikuti tema aplikasi.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r1 = (n) => Math.round(n * 10) / 10;

// garis tren kecil + area
function sparkline(values, { w = 120, h = 36, cls = 'spark', label = '' } = {}) {
  const v = values.map((x) => Number(x) || 0);
  if (v.length < 2) return '';
  const max = Math.max(...v), min = Math.min(...v, 0), span = max - min || 1;
  const pts = v.map((y, i) => [r1((i / (v.length - 1)) * (w - 4) + 2), r1(h - 3 - ((y - min) / span) * (h - 8))]);
  const line = pts.map((p) => p.join(',')).join(' ');
  const area = `2,${h} ${line} ${w - 2},${h}`;
  const last = pts[pts.length - 1];
  return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(label)}" preserveAspectRatio="none">`
    + `<polygon class="sp-area" points="${area}"/><polyline class="sp-line" points="${line}"/>`
    + `<circle class="sp-dot" cx="${last[0]}" cy="${last[1]}" r="2.8"/></svg>`;
}

// cincin persentase dengan penanda target
function ring(pct, { size = 64, stroke = 7, target = null, tone = 'ok' } = {}) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, p = pct === null || pct === undefined ? 0 : Math.max(0, Math.min(100, pct));
  let mark = '';
  if (target !== null) {
    const a = (target / 100) * 2 * Math.PI - Math.PI / 2, cx = size / 2, cy = size / 2;
    const x1 = cx + (r - stroke) * Math.cos(a), y1 = cy + (r - stroke) * Math.sin(a), x2 = cx + (r + stroke) * Math.cos(a), y2 = cy + (r + stroke) * Math.sin(a);
    mark = `<line class="rg-target" x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}"><title>Target ${target}%</title></line>`;
  }
  return `<svg class="ring tone-${tone}" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">`
    + `<circle class="rg-bg" cx="${size / 2}" cy="${size / 2}" r="${r1(r)}" stroke-width="${stroke}"/>`
    + `<circle class="rg-fg" cx="${size / 2}" cy="${size / 2}" r="${r1(r)}" stroke-width="${stroke}" stroke-dasharray="${r1((p / 100) * c)} ${r1(c)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`
    + mark + '</svg>';
}

// donat komposisi: segs = [{n, cls, label}]
function donut(segs, { size = 150, stroke = 22, center = '', sub = '' } = {}) {
  const total = segs.reduce((s, x) => s + x.n, 0) || 1, r = (size - stroke) / 2, c = 2 * Math.PI * r;
  let off = 0, out = '';
  for (const s of segs) {
    if (!s.n) continue;
    const len = (s.n / total) * c;
    out += `<circle class="dn ${s.cls}" cx="${size / 2}" cy="${size / 2}" r="${r1(r)}" stroke-width="${stroke}" stroke-dasharray="${r1(Math.max(len - 2, 0.5))} ${r1(c)}" stroke-dashoffset="${r1(-off)}" transform="rotate(-90 ${size / 2} ${size / 2})"><title>${esc(s.label)}: ${s.n}</title></circle>`;
    off += len;
  }
  return `<svg class="donut" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(segs.map((s) => s.label + ' ' + s.n).join(', '))}">`
    + `<circle class="dn-bg" cx="${size / 2}" cy="${size / 2}" r="${r1(r)}" stroke-width="${stroke}"/>${out}`
    + `<text x="50%" y="48%" class="dn-c">${esc(center)}</text><text x="50%" y="63%" class="dn-s">${esc(sub)}</text></svg>`;
}

// batang (jumlah trip) + garis (on-time %) per hari
function combo(days, { w = 640, h = 220, target = 95 } = {}) {
  const padL = 34, padR = 40, padT = 14, padB = 26, iw = w - padL - padR, ih = h - padT - padB;
  const maxBar = Math.max(1, ...days.map((d) => d.trip));
  const step = iw / days.length, bw = Math.max(4, Math.min(28, step * 0.62));
  const y = (v) => padT + ih - (v / maxBar) * ih;
  const yp = (p) => padT + ih - (p / 100) * ih;
  let g = '';
  // garis bantu
  [0, 0.5, 1].forEach((t) => {
    const yy = r1(padT + ih - t * ih);
    g += `<line class="cb-grid" x1="${padL}" x2="${w - padR}" y1="${yy}" y2="${yy}"/>`
      + `<text class="cb-ax" x="${padL - 6}" y="${yy + 4}" text-anchor="end">${Math.round(t * maxBar)}</text>`
      + `<text class="cb-ax" x="${w - padR + 6}" y="${yy + 4}">${Math.round(t * 100)}%</text>`;
  });
  g += `<line class="cb-target" x1="${padL}" x2="${w - padR}" y1="${r1(yp(target))}" y2="${r1(yp(target))}"><title>Target ${target}%</title></line>`;
  const pts = [];
  const every = Math.ceil(days.length / 10);
  days.forEach((d, i) => {
    const cx = padL + step * i + step / 2;
    const bh = (d.trip / maxBar) * ih;
    g += `<rect class="cb-bar${d.today ? ' today' : ''}" x="${r1(cx - bw / 2)}" y="${r1(y(d.trip))}" width="${r1(bw)}" height="${r1(Math.max(bh, d.trip ? 2 : 0))}" rx="3"><title>${esc(d.label)}: ${d.trip} trip${d.ontime !== null ? ', on-time ' + Math.round(d.ontime) + '%' : ''}</title></rect>`;
    if (d.ontime !== null) pts.push([r1(cx), r1(yp(d.ontime)), d]);
    if (i % every === 0 || i === days.length - 1) g += `<text class="cb-ax" x="${r1(cx)}" y="${h - 8}" text-anchor="middle">${esc(d.short)}</text>`;
  });
  if (pts.length > 1) g += `<polyline class="cb-line" points="${pts.map((p) => p[0] + ',' + p[1]).join(' ')}"/>`;
  pts.forEach((p) => { g += `<circle class="cb-pt${p[2].ontime < target ? ' low' : ''}" cx="${p[0]}" cy="${p[1]}" r="3.2"><title>${esc(p[2].label)}: on-time ${Math.round(p[2].ontime)}%</title></circle>`; });
  return `<svg class="combo" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Trip per hari dan persentase on-time">${g}</svg>`;
}

module.exports = { sparkline, ring, donut, combo };
