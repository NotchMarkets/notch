// The landing page. The steel rule in the hero carries a notch at the live price of each market it shows; it reads them
// out one by one, or whichever one you point at, and parts down the middle as you scroll into the next chapter.
import { chrome, LANDING, caBar, $, put, api, esc, big, usd, cents, hlc, span, tally, config } from '/common.js';
chrome(LANDING, ['/markets', 'Open markets']);
const still = matchMedia('(prefers-reduced-motion:reduce)').matches, clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)), mix = (a, b, t) => a + (b - a) * t, ease = (t) => t * t * (3 - 2 * t), part = (t, a, b) => ease(clamp((t - a) / (b - a)));
const stage = $('hero'), pin = stage.querySelector('.pin'), canvas = $('gl'), read = $('read'), l1 = stage.querySelector('.l1'), l2 = stage.querySelector('.l2'), lead = $('lead'), opened = $('opened');

// ------------------------------------------------------------------ which markets are cut into the rule
const listP = api('/api/markets').catch(() => null);
/** One outcome per question, the most open ones first, taking turns between categories. Exactly one half is what Hyperliquid shows before anybody has put a price on it, so those are left out. */
function choose(data) {
  const pool = new Map(); for (const g of data?.groups || []) { const best = g.outcomes.filter((o) => !o.fallback && o.hl > 0.02 && o.hl < 0.98 && o.hl !== 0.5).sort((a, b) => Math.abs(a.hl - 0.5) - Math.abs(b.hl - 0.5))[0]; if (!best) continue; const weight = (g.outcomes.length > 2 ? 2 : 0) + (best.bid && best.ask ? 1 : 0), list = pool.get(g.category) || []; list.push({ g, o: best, p: best.hl, weight }); pool.set(g.category, list); }
  for (const l of pool.values()) l.sort((a, b) => b.weight - a.weight || (b.g.expiry || 0) - (a.g.expiry || 0)); const out = [], lists = [...pool.values()].sort((a, b) => b.length - a.length);
  while (lists.some((l) => l.length)) for (const l of lists) { const x = l.shift(); if (x) out.push(x); } return out;
}
/** A market in two lines: what it belongs to, and what it asks. "BTC above 48,000 at Dec 18, 2026 08:00 UTC?" keeps its date in the first line. */
const words = ({ g, o }) => { if (g.outcomes.length > 1) return [g.title, o.title]; const m = /^(.+?) (at|on|by) ([A-Z][a-z]{2} \d{1,2}), \d{4} (\d\d:\d\d) UTC\??$/.exec(g.title); if (m) return [`${g.category}, ${m[2] === 'by' ? 'by' : 'on'} ${m[3]} at ${m[4]} UTC`, m[1]]; const s = /^(.+?): (.+)$/.exec(g.title); return s ? [s[1], s[2]] : [g.category, g.title]; };

// ------------------------------------------------------------------ the hero
let rule = null, X = 10, notches = [], cur = -1, from = 0, to = 0, moved = -9, held = false, scroll = 0, shown = '';
function tell(i) { // put market i in the readout
  const n = notches[i]; cur = i; if (!n) return; const key = n.o.id + ':' + n.p; if (key === shown) return; const first = !shown; shown = key;
  const fill = () => { const [q, o] = words(n); $('rQ').textContent = q; $('rO').textContent = o; $('r0').textContent = n.o.sides[0]; $('p0').textContent = hlc(n.p); $('r1').textContent = n.o.sides[1]; $('p1').textContent = hlc(1 - n.p); read.href = '/market?id=' + n.o.id; read.classList.remove('off'); };
  read.hidden = false; if (first) return fill(); read.classList.add('off'); setTimeout(fill, 230);
}
function aim(i, now) { if (i === cur || !notches[i]) return; from = where(now); to = (notches[i].p - 0.5) * 2 * X; moved = now; tell(i); }
const where = (now) => mix(from, to, 1 - Math.pow(1 - clamp((now - moved) / 0.75), 3));

async function hero() {
  const data = await listP, picks = choose(data); let pts = [];
  for (const x of picks) if (pts.length < 38 && pts.every((y) => Math.abs(y.p - x.p) > 0.0125)) pts.push(x);
  notches = pts; // in the order they will be read
  const tall = () => innerWidth / innerHeight < 1, size = () => [pin.clientWidth, pin.clientHeight];
  if (notches.length) { tell(0); from = to = (notches[0].p - 0.5) * 2 * X; }
  let mod; try { await document.fonts.load('700 40px Shoulders'); mod = await import('/rule.js'); rule = mod.createRule(canvas, { dust: tall() ? 220 : 420 }); } catch { pin.classList.add('flat'); return; } // no WebGL: the words and the readout still stand on their own
  X = mod.X; rule.setNotches((notches.length ? notches : [0.08, 0.17, 0.235, 0.31, 0.42, 0.5, 0.585, 0.634, 0.72, 0.81, 0.9].map((p) => ({ p }))).map((n, i) => ({ price: n.p, deep: 1 - (i % 4) * 0.25 })));
  let ratio = Math.min(1.5, devicePixelRatio || 1), slow = 0, t0 = 0, last = 0, next = 6.2, px = null;
  const fit = () => rule.resize(...size(), ratio); fit(); addEventListener('resize', fit);

  function frame(ms) {
    const now = ms / 1000; t0 ||= now; const t = still ? 8 : now - t0, p = still ? 0 : scroll, [w, h] = size(), up = w / h < 1;
    if (!still && last) { const d = ms - last; slow = mix(slow, clamp(d, 0, 60), 0.05); if (slow > 26 && ratio > 0.7 && t > 3) { ratio = Math.max(0.7, ratio * 0.82); slow = 12; fit(); } } last = ms;
    if (!still && notches.length > 1 && !held && p < 0.12 && t > next) { aim((cur + 1) % notches.length, now); next = t + 4.4; }
    const r = where(now), a = part(p, 0, 0.42), open = part(p, 0.3, 0.86), sway = still ? 0 : 1 - a;
    const pose = up ? { dist: mix(25, 21, a), yaw: mix(-0.34, 0, a), pitch: mix(0.2, 0, a), roll: mix(0.12, 0, a), x: mix(clamp(r, -7.4, 7.4) + 0.5, 0, a), y: mix(0.15, 0, a) } : { dist: mix(clamp(20 * (1.6 / (w / h)) ** 0.5, 19, 24), 17.5, a), yaw: mix(-0.3, 0, a), pitch: mix(0.16, 0, a), roll: mix(0.1, 0, a), x: 0, y: mix(0.1, 0, a) };
    pose.yaw += Math.sin(t * 0.21) * 0.035 * sway + (px ? px[0] * 0.05 * sway : 0); pose.pitch += Math.sin(t * 0.16 + 1) * 0.02 * sway + (px ? px[1] * 0.03 * sway : 0);
    rule.draw({ ...pose, time: t, sweep: still ? 99 : mix(-16, 16, part(t, 0.25, 2.5)) + (t > 2.5 ? 80 : 0), read: r, hot: notches.length ? 4.2 * part(t, 1.7, 2.8) * (1 - part(p, 0.2, 0.5)) : 0, spread: open * 7, bloom: 0.5 * (1 - part(p, 0.28, 0.5)), beam: (up ? 1.1 : 1.5) * (1 - part(p, 0.06, 0.42)), flat: part(p, 0.7, 0.86) });
    canvas.classList.add('on');
  }
  pin.addEventListener('pointermove', (e) => { const b = pin.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; if (e.pointerType !== 'touch') px = [(x / b.width) * 2 - 1, (y / b.height) * 2 - 1]; if (scroll > 0.12 || !notches.length) return;
    const u = rule.under(x, y), near = u.off < 2.6 ? notches.reduce((m, n, i) => (Math.abs(n.p - u.price) < Math.abs(notches[m].p - u.price) ? i : m), 0) : -1, hit = near >= 0 && Math.abs(notches[near].p - u.price) < 0.05 && !e.target.closest('a,button'); pin.style.cursor = hit ? 'pointer' : ''; held = hit || !!e.target.closest('.read'); if (hit) aim(near, performance.now() / 1000); });
  pin.addEventListener('pointerleave', () => { held = false; px = null; pin.style.cursor = ''; });
  pin.addEventListener('click', (e) => { if (e.target.closest('a,button') || scroll > 0.12 || !notches.length) return; const b = pin.getBoundingClientRect(), u = rule.under(e.clientX - b.left, e.clientY - b.top); if (u.off > 2.6) return; const i = notches.reduce((m, n, k) => (Math.abs(n.p - u.price) < Math.abs(notches[m].p - u.price) ? k : m), 0); if (Math.abs(notches[i].p - u.price) < 0.05) location.href = '/market?id=' + notches[i].o.id; });
  if (still) { frame(1); addEventListener('resize', () => frame(1)); return; }
  let on = true, raf = 0; const loop = (ms) => { raf = 0; if (!on || document.hidden) { last = 0; return; } frame(ms); raf = requestAnimationFrame(loop); }, wake = () => { if (!raf) raf = requestAnimationFrame(loop); };
  new IntersectionObserver(([e]) => { on = e.isIntersecting; on && wake(); }).observe(pin); document.addEventListener('visibilitychange', wake); wake();
}

// ------------------------------------------------------------------ what scrolling moves
const sticks = $('sticks'); let halves = [];
function onScroll() {
  const r = stage.getBoundingClientRect(), room = r.height - innerHeight; scroll = still || room <= 0 ? 0 : clamp(-r.top / room); const w = innerWidth, a = part(scroll, 0.02, 0.34), fade = 1 - part(scroll, 0.02, 0.2);
  if (!still && r.bottom > 0) { l1.style.transform = `translate3d(${(-a * w * 1.05).toFixed(1)}px,0,0)`; l2.style.transform = `translate3d(${(a * w * 1.05).toFixed(1)}px,0,0)`; lead.style.opacity = fade; lead.style.visibility = fade ? '' : 'hidden'; read.style.opacity = fade < 1 ? fade : ''; read.style.visibility = fade ? '' : 'hidden'; const o = part(scroll, 0.72, 0.86); opened.style.opacity = o; opened.style.transform = `scale(${mix(0.94, 1, o).toFixed(4)})`; }
  if (halves.length) { const s = sticks.getBoundingClientRect(), k = still ? 1 : part((innerHeight - s.top) / (innerHeight * 0.78), 0.1, 1); halves[0].setAttribute('transform', `translate(${(-130 * (1 - k)).toFixed(1)} 0)`); halves[1].setAttribute('transform', `translate(${(130 * (1 - k)).toFixed(1)} 0)`); }
}
let due = false; const queue = () => { if (!due) { due = true; requestAnimationFrame(() => { due = false; onScroll(); }); } }; addEventListener('scroll', queue, { passive: true }); addEventListener('resize', queue);

// the tally stick: one outline, cut by the same notches above and below the split
{ const cuts = [96, 150, 204, 258, 330, 356, 382, 520, 574, 690, 716, 742, 768, 900, 1010], wide = new Set([96, 150, 204, 258, 520, 574, 900]), half = (y, dir) => { let d = `M0 ${y}`; for (const x of cuts) { const w = wide.has(x) ? 26 : 10; d += `H${x - w / 2}L${x} ${y + dir * 40}L${x + w / 2} ${y}`; } const e = y + dir * 84; return d + (dir < 0 ? `H1172L1200 ${y - 30}V${e + 14}L1150 ${e}H60L0 ${e + 22}Z` : `H1060L1048 ${e - 18}L1010 ${e}H60L0 ${e - 22}Z`); };
  sticks.innerHTML = `<g><path d="${half(122, -1)}" fill="#dfeee2"/><text x="34" y="78" fill="#000">the stock</text></g><g><path d="${half(128, 1)}" fill="#00c805"/><text x="34" y="203" fill="#000">the foil</text></g>`; halves = [...sticks.querySelectorAll('g')]; }

// ------------------------------------------------------------------ one dollar, two sides
{ const cut = stage.ownerDocument.querySelector('.cut'), range = $('dP'); let end = null; const paint = () => { const y = +range.value, n = 100 - y; $('dY').textContent = y + '¢'; $('dN').textContent = n + '¢'; cut.style.setProperty('--p', end === null ? y : end ? 100 : 0); cut.classList.toggle('done', end !== null); document.querySelectorAll('[data-f]').forEach((b) => b.classList.toggle('on', end !== null && +b.dataset.f === end));
    $('dR').textContent = end === null ? 'Drag the notch, then decide how it ends.' : `${end ? 'Yes' : 'No'} takes the whole dollar: ${end ? y : n}¢ turned into 100¢. ${end ? 'No' : 'Yes'} pays nothing.`; };
  range.oninput = () => { end = null; cut.classList.add('drag'); paint(); }; range.onchange = () => cut.classList.remove('drag'); document.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { end = end === +b.dataset.f ? null : +b.dataset.f; cut.classList.remove('drag'); paint(); })); }

// ------------------------------------------------------------------ live markets and the numbers from the chain
function list(data) {
  const picks = choose(data).slice(0, 9); if (!picks.length) { if (!$('comb').querySelector('.it')) put($('comb'), '<p class="dim" style="padding:18px 0">Hyperliquid is not answering right now. The list comes back by itself.</p>'); return; }
  put($('comb'), picks.map((x) => { const [q, o] = words(x); return `<a class="it" href="/market?id=${x.o.id}"><span class="t"><span>${esc(q)}</span><b>${esc(o)}</b></span>${tally(x.p)}<span class="pr y"><small>${esc(x.o.sides[0])}</small>${hlc(x.p)}</span><span class="pr"><small>${esc(x.o.sides[1])}</small>${hlc(1 - x.p)}</span></a>`; }).join(''));
}
listP.then(list); setInterval(() => document.hidden || api('/api/markets').then(list).catch(() => {}), 15000);
Promise.all([config(), api('/api/stats').catch(() => ({})), api('/api/gas').catch(() => null)]).then(([c, s, g]) => {
  const n = s.markets || 0, all = (cls, v) => document.querySelectorAll('.' + cls).forEach((e) => (e.textContent = v)); if (n) $('allM').textContent = `All ${n} markets`;
  if (c.chainId) { all('cBond', usd(c.bond, 0)); all('cWin', span(c.window)); all('cRul', span(c.ruling)); all('cFee', c.feeBps / 100 + '%'); for (const [id, p] of [['f50', 50], ['f20', 20], ['f05', 5]]) $(id).textContent = ((p * c.feeBps) / 10000).toFixed(2) + '¢'; }
  $('stat').textContent = n ? `${n} outcomes live. ${c.book ? 'Trading is open on ' + c.network + '.' : 'Trading opens when the contracts are on Robinhood Chain.'}` : '';
  $('nums').textContent = s.live ? s.trades ? `So far: $${big(s.volume)} traded here, $${big(s.backing)} behind shares, $${big(s.locked)} waiting in orders.` : s.locked !== '0' ? `$${big(s.locked)} is waiting in open orders.` : 'No trades here yet. The first notch is yours.' : c.chainId && !c.book ? 'Trading opens when the contracts are on Robinhood Chain.' : '';
  if (g?.order) $('gasT').textContent = `, and an order costs about ${g.order}`;
  if (c.book) { const at = (id, a) => a && ($(id).innerHTML = c.explorer ? `<a href="${c.explorer}/address/${a}" target="_blank" rel="noopener">${a}</a>` : a); at('aB', c.book); at('aO', c.oracle); at('aQ', c.qfactory); $('rdM').classList.add('ok'); if (c.sink && c.explorer) { $('sinkL').href = `${c.explorer}/address/${c.sink}`; $('sinkP').hidden = false; } }
  caBar($('ca'), c.token);
});
onScroll(); hero();
