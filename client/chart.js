// One line and a few marks: Hyperliquid's price of one side over three days, with the trades made here cut into it.
// Point at it, or focus it and use the arrow keys, to read any moment.
const NS = 'http://www.w3.org/2000/svg', H = 216, TOP = 10, FOOT = 26, GUT = 46, HOUR = 3600e3;
const el = (tag, at, to) => { const n = document.createElementNS(NS, tag); for (const k in at) n.setAttribute(k, at[k]); to?.appendChild(n); return n; };
const c1 = (v) => (v * 100).toFixed(1) + '¢';
const time = (t) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hour12: false }) + ' UTC';
/** The widest round step that still leaves at least two lines inside the range. */
const step = (r) => [0.25, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005].find((s) => r / s >= 2) || 0.005;

export function priceChart(box) {
  const svg = el('svg', { role: 'img', height: H }), tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; box.tabIndex = 0; box.append(svg, tip);
  let d = null, W = 0, X, at = -1, cross, dot;
  const lines = (rows) => { tip.textContent = ''; for (const [strong, rest] of rows) { const p = document.createElement('p'), b = document.createElement('b'); b.textContent = strong; p.append(b, ' ' + rest); tip.append(p); } };

  function draw() {
    W = box.clientWidth; if (!d || !W || d.line.length < 2) return; svg.textContent = ''; svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', W); svg.setAttribute('aria-label', d.label);
    const L = d.line, t0 = L[0][0], t1 = L[L.length - 1][0], vals = [...L.map((p) => p[1]), ...d.marks.map((m) => m.price)], mid = (Math.min(...vals) + Math.max(...vals)) / 2, half = Math.max(0.02, (Math.max(...vals) - Math.min(...vals)) * 0.58);
    const lo = Math.max(0, mid - half), hi = Math.min(1, mid + half), s = step(hi - lo), right = W - GUT, base = H - FOOT, Y = (v) => base - ((v - lo) / (hi - lo)) * (base - TOP); X = (t) => ((t - t0) / (t1 - t0 || 1)) * right;
    for (let v = Math.ceil(lo / s - 1e-9) * s; v <= hi + 1e-9; v += s) { el('line', { x1: 0, x2: right, y1: Y(v), y2: Y(v), class: 'g' }, svg); const t = el('text', { x: W - 4, y: Y(v) + 4, 'text-anchor': 'end' }, svg); t.textContent = (v * 100).toFixed(s < 0.01 ? 1 : 0) + '¢'; }
    const span = t1 - t0, every = span > 40 * HOUR ? 24 * HOUR : span > 16 * HOUR ? 6 * HOUR : span > 5 * HOUR ? 2 * HOUR : HOUR; let edge = -60;
    for (let t = Math.ceil(t0 / every) * every; t <= t1; t += every) { const x = X(t); if (x < 4 || x > right - 30 || x - edge < 60) continue; edge = x; el('line', { x1: x, x2: x, y1: base, y2: base + 6, class: 'g' }, svg); const n = el('text', { x: x + 5, y: H - 8 }, svg); n.textContent = new Date(t).toLocaleString('en-US', every >= 24 * HOUR ? { month: 'short', day: 'numeric', timeZone: 'UTC' } : { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }); }
    const path = L.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('');
    el('path', { d: `${path}L${right} ${base}L0 ${base}Z`, fill: d.color, opacity: 0.1 }, svg); el('line', { x1: 0, x2: right, y1: base, y2: base, class: 'g' }, svg);
    el('path', { d: path, fill: 'none', stroke: d.color, 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
    for (const m of d.marks) if (m.at >= t0 && m.at <= t1 + 2 * HOUR) el('rect', { x: Math.min(right, X(m.at)) - 2.5, y: Y(m.price) - 8, width: 5, height: 16, class: 'k' }, svg);
    cross = el('line', { y1: TOP - 6, y2: base, class: 'x', visibility: 'hidden' }, svg); dot = el('circle', { r: 5, fill: d.color, class: 'o', cx: X(t1), cy: Y(L[L.length - 1][1]) }, svg); draw.Y = Y;
    if (at >= 0) show(Math.min(at, L.length - 1));
  }
  function show(i) {
    at = i; const [t, v] = d.line[i], x = X(t), gap = d.line[1][0] - d.line[0][0]; cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible'); dot.setAttribute('cx', x); dot.setAttribute('cy', draw.Y(v));
    const here = d.marks.filter((m) => Math.abs(m.at - t) <= Math.max(gap / 2, ((t - d.line[0][0]) / (x || 1)) * 4 || gap / 2));
    lines([[c1(v), 'on Hyperliquid'], ...here.slice(0, 3).map((m) => [c1(m.price), `${m.size} shares here`]), ...(here.length > 3 ? [[`+${here.length - 3}`, 'more trades here']] : [])]); const when = document.createElement('p'); when.textContent = time(t); tip.append(when);
    tip.hidden = false; const w = tip.offsetWidth; tip.style.left = Math.max(0, Math.min(W - w, x > W / 2 ? x - w - 12 : x + 12)) + 'px';
  }
  function hide() { at = -1; tip.hidden = true; if (!d || !cross) return; cross.setAttribute('visibility', 'hidden'); const p = d.line[d.line.length - 1]; dot.setAttribute('cx', X(p[0])); dot.setAttribute('cy', draw.Y(p[1])); }
  const nearest = (x) => { const L = d.line, t = L[0][0] + (x / (W - GUT)) * (L[L.length - 1][0] - L[0][0]); let a = 0, b = L.length - 1; while (b - a > 1) { const m = (a + b) >> 1; L[m][0] < t ? (a = m) : (b = m); } return t - L[a][0] < L[b][0] - t ? a : b; };
  box.addEventListener('pointermove', (e) => d && cross && show(nearest(Math.min(W - GUT, Math.max(0, e.clientX - box.getBoundingClientRect().left))))); box.addEventListener('pointerleave', hide); box.addEventListener('blur', hide);
  box.addEventListener('keydown', (e) => { const k = { ArrowLeft: -1, ArrowRight: 1, Home: -1e9, End: 1e9 }[e.key]; if (!k || !d || !cross) return; e.preventDefault(); const n = d.line.length - 1; show(Math.min(n, Math.max(0, (at < 0 ? n : at) + k * (e.shiftKey ? 12 : 1)))); });
  new ResizeObserver(draw).observe(box);
  /** line: [[ms, 0..1]], marks: [{ at, price 0..1, size }], color, label. Returns false when there is too little to draw. */
  return { set(next) { const same = d && JSON.stringify(next) === JSON.stringify(d); d = next; const ok = d.line.length > 1; box.hidden = !ok; if (ok && !same) draw(); return ok; } };
}
