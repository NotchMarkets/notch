// What Hyperliquid lists, what the contracts say, and the views the API serves from both.
// Nothing here is a ledger: balances, orders and results are read from the chain every time they are shown.
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { hl, spare, buildCatalog, describeOutcome, describeQuestion, resultOf, knownResult } from './hl.js';
import { provider, book, oracle, erc20, readMany, follow, reason } from './chain.js';
import { NAME, TICKER, CHAIN_ID, MAINNET, NETWORK, PUBLIC_RPC, EXPLORER, BOOK, ORACLE, QFACTORY, START_BLOCK, SITE, X_URL, GH_URL, TOKEN, DATA_PATH, num } from './config.js';

const ZERO = ethers.ZeroAddress;

// ------------------------------------------------------------------ Hyperliquid mirror
export const mirror = { catalog: { outcomes: new Map(), groups: [] }, templates: {}, mids: {}, at: 0, midsAt: 0, error: '' };
// outcomes that have left Hyperliquid's live list, kept so that positions in them stay readable
const past = new Map();
if (DATA_PATH && existsSync(DATA_PATH)) { try { for (const d of JSON.parse(readFileSync(DATA_PATH, 'utf8')).past || []) past.set(d.id, d); } catch {} }
let pastDirty = false;
const remember = (id, d) => { past.set(id, { ...d, kv: undefined }); pastDirty = true; };
export function savePast() {
  if (past.size > 4000) { const keep = new Set(chain.listed); for (const id of past.keys()) { if (past.size <= 3000) break; if (!keep.has(id)) past.delete(id); } }
  if (!DATA_PATH || !pastDirty) return; pastDirty = false;
  try { mkdirSync(path.dirname(DATA_PATH), { recursive: true }); writeFileSync(DATA_PATH, JSON.stringify({ past: [...past.values()] })); } catch {}
}

export async function refreshCatalog() {
  try {
    const [meta, tpl] = await Promise.all([hl({ type: 'outcomeMeta' }), hl({ type: 'outcomeTemplates' })]);
    if (!meta || !Array.isArray(meta.outcomes)) throw new Error('unexpected outcomeMeta');
    mirror.templates = Object.fromEntries((tpl || []).map((t) => [t.id, t]));
    const next = buildCatalog(meta, tpl);
    for (const [id, d] of mirror.catalog.outcomes) if (!next.outcomes.has(id)) remember(id, d); // settled, or taken off the list
    mirror.catalog = next; mirror.at = Date.now(); mirror.error = '';
  } catch (e) { mirror.error = e.message; }
}
export async function refreshMids() { try { const m = await hl({ type: 'allMids' }); if (m && typeof m === 'object') { mirror.mids = m; mirror.midsAt = Date.now(); } } catch {} }
export const isLive = (id) => mirror.catalog.outcomes.has(id);
/** Hyperliquid's mid price of one side, 0 to 1, or null. */
export const hlMid = (id, side = 0) => { const v = Number(mirror.mids['#' + (id * 10 + side)]); return Number.isFinite(v) ? v : null; };

const unknown = (id) => ({ id, title: `Outcome ${id}`, sides: ['Yes', 'No'], rules: '', category: 'Other', kind: 'binary', expiry: 0, venue: '', unknown: true });
const misses = new Map(); // ids Hyperliquid had nothing on, so that asking twice does not ask Hyperliquid twice
const known = (id) => mirror.catalog.outcomes.get(id) || past.get(id) || null;
/** Description of any outcome id: live on Hyperliquid, settled there, or unknown. */
export async function describe(id) {
  const k = known(id); if (k) return k;
  if (Date.now() - (misses.get(id) || 0) < 120_000 || !spare(20)) return unknown(id);
  try {
    const s = await resultOf(id);
    if (s && s.spec) {
      const parent = s.question && s.question.name ? describeQuestion({ question: 0, name: s.question.name, description: s.question.description }, mirror.templates) : null;
      const d = describeOutcome(s.spec, mirror.templates, parent);
      if (parent) { d.questionTitle = parent.title; if (!d.rules || d.rules.length < 40) d.rules = (d.rules ? d.rules + ' ' : '') + parent.rules; }
      remember(id, d); return past.get(id);
    }
  } catch {}
  if (misses.size > 5000) misses.clear(); misses.set(id, Date.now()); return unknown(id);
}
export const fullTitle = (d) => (d.questionTitle ? d.questionTitle + ': ' : '') + d.title;

// ------------------------------------------------------------------ chain state
export const fixed = {}; // values set when the contracts were deployed, read once
export const chain = { snaps: new Map(), listed: [], block: 0, at: 0, error: '', totals: { cash: '0', backing: '0', locked: '0', volume: '0', trades: 0, orders: 0 } };
const snapToObj = (r) => ({ bid: Number(r[0]), ask: Number(r[1]), last: Number(r[2]), backing: r[3].toString(), volume: r[4].toString(), trades: Number(r[5]), status: Number(r[6]), value: Number(r[7]) });
const EMPTY = { bid: 0, ask: 0, last: 0, backing: '0', volume: '0', trades: 0, status: 0, value: 0 };
export const snapOf = (id) => chain.snaps.get(id) || EMPTY;
export async function readFixed() {
  if (fixed.done || !book) return;
  const r = await readMany([[book, 'usdc'], [book, 'sink'], [book, 'feeBps'], [oracle, 'bond'], [oracle, 'window'], [oracle, 'ruling'], [oracle, 'arbiter']]);
  Object.assign(fixed, { usdc: r[0], sink: r[1], feeBps: Number(r[2]), bond: r[3].toString(), window: Number(r[4]), ruling: Number(r[5]), arbiter: r[6], done: true });
}
async function refreshListed(count) {
  const from = chain.listed.length; if (count <= from) return;
  const more = await readMany(Array.from({ length: Math.ceil((count - from) / 200) }, (_, i) => [book, 'marketsPage', [from + i * 200, 200]]));
  if (chain.listed.length === from) chain.listed = [...chain.listed, ...more.flat().map(Number)];
}
/**
 * Which markets to read this round. Everything live on Hyperliquid, every settled market that still holds the most
 * money, and a moving window over the rest: anyone can list an id for a fraction of a cent, so the rest has no limit
 * and must never decide how much work a round is.
 */
let cursor = 0;
function roundIds() {
  const live = [...mirror.catalog.outcomes.keys()], rest = chain.listed.filter((id) => !isLive(id)), seen = (id) => chain.snaps.has(id);
  const open = rest.filter((id) => seen(id) && snapOf(id).backing !== '0').sort((a, b) => Number(BigInt(snapOf(b).backing) - BigInt(snapOf(a).backing))).slice(0, 300), isOpen = new Set(open);
  const fresh = rest.filter((id) => !seen(id)).slice(0, 360), others = rest.filter((id) => seen(id) && !isOpen.has(id)), turn = [];
  for (let i = 0; i < Math.min(60, others.length); i++) turn.push(others[(cursor + i) % others.length]);
  cursor = others.length ? (cursor + turn.length) % others.length : 0;
  return [...new Set([...live, ...open, ...fresh, ...turn])];
}
export async function refreshChain() {
  if (!book) return;
  try {
    await readFixed();
    const [n, tc, tb, tl, nextId] = await readMany([[book, 'marketCount'], [book, 'totalCash'], [book, 'totalBacking'], [book, 'totalLocked'], [book, 'nextOrderId']]), head = await provider.getBlockNumber();
    await refreshListed(Number(n));
    const ids = roundIds(), snaps = await readMany(ids.map((id) => [book, 'snapshot', [id, ZERO]]));
    ids.forEach((id, i) => chain.snaps.set(id, snapToObj(snaps[i])));
    const keep = new Set(chain.listed); for (const id of chain.snaps.keys()) if (!keep.has(id) && !isLive(id)) chain.snaps.delete(id);
    let vol = 0n, trades = 0; for (const s of chain.snaps.values()) { vol += BigInt(s.volume); trades += s.trades; }
    chain.totals = { cash: tc.toString(), backing: tb.toString(), locked: tl.toString(), volume: vol.toString(), trades, orders: Number(nextId) - 1 };
    chain.block = head; chain.at = Date.now(); chain.error = '';
  } catch (e) { chain.error = reason(e); }
}

// ------------------------------------------------------------------ the book's events: recent trades, and which markets each address has touched
export const tape = []; // the last trades anywhere, oldest first
const perMarket = new Map(), touched = new Map(), times = new Map();
const touch = (who, id) => { const k = who.toLowerCase(); let s = touched.get(k); if (!s) touched.set(k, (s = new Set())); s.add(id); };
const onBookEvent = (ev, l) => {
  const a = ev.args, id = a.market === undefined ? 0 : Number(a.market);
  if (ev.name === 'Trade') {
    const t = { market: id, price: Number(a.price), amount: a.amount.toString(), takerIsBid: a.takerIsBid, kind: Number(a.kind), maker: a.maker, taker: a.taker, block: l.blockNumber, tx: l.transactionHash };
    tape.push(t); if (tape.length > 900) tape.splice(0, 300);
    let m = perMarket.get(id); if (!m) perMarket.set(id, (m = [])); m.push(t); if (m.length > 60) m.splice(0, 30);
    touch(a.maker, id); touch(a.taker, id);
  } else if (ev.name === 'Placed') touch(a.owner, id);
  else if (ev.name === 'Split') touch(a.who, id);
  else if (ev.name === 'Transfer' && a.amount > 0n) touch(a.to, id);
};
let bookLog = null, whole = false, indexed = false, reading = null;
/** Read the book's events up to now. Only an index that began at the deployment block knows every market an address has touched. */
export const readBookLog = () => (!book ? Promise.resolve() : (reading ||= (async () => {
  const head = await provider.getBlockNumber();
  if (!bookLog) { const from = START_BLOCK || Math.max(0, head - 5_000_000); whole = from === START_BLOCK || from === 0; bookLog = follow(book, from, onBookEvent); }
  const done = await bookLog.next(head); indexed = whole && (indexed || done);
})().finally(() => { reading = null; })));
/** When a block was made, in ms. Only asked for trades that are about to be shown. */
async function stamp(trades) {
  const want = [...new Set(trades.map((t) => t.block))].filter((b) => !times.has(b)).slice(0, 12); if (times.size > 5000) times.clear();
  await Promise.all(want.map(async (b) => { try { const x = await provider.send('eth_getBlockByNumber', ['0x' + b.toString(16), false]); if (x) times.set(b, Number(BigInt(x.timestamp)) * 1000); } catch {} }));
  return trades.map((t) => ({ ...t, at: times.get(t.block) || 0 }));
}

// ------------------------------------------------------------------ views
/** Keep an answer for `ms`, and let everyone who asks while it is being made share it. A negative `ms` reads again regardless. */
function shared(max = 500) {
  const m = new Map();
  return async (key, ms, make) => {
    const c = m.get(key); if (c && ms >= 0 && (c.p || Date.now() - c.at < ms)) return c.p || c.v;
    const e = { at: 0, v: undefined, p: null }; if (m.size >= max) for (const k of [...m.keys()].slice(0, max / 2)) m.delete(k);
    m.set(key, e); e.p = make(); try { e.v = await e.p; e.at = Date.now(); return e.v; } catch (err) { if (m.get(key) === e) m.delete(key); throw err; } finally { e.p = null; }
  };
}
const FRESH = num('VIEW_MS', 1000), l2 = shared(), candles = shared(), markets = shared(), accounts = shared(1500);

export const config = (extra) => ({ name: NAME, ticker: TICKER, chainId: CHAIN_ID, chainHex: '0x' + CHAIN_ID.toString(16), rpcUrl: PUBLIC_RPC, explorer: EXPLORER, network: NETWORK, gas: 'HYPE',
  book: BOOK, oracle: ORACLE, qfactory: QFACTORY, usdc: fixed.usdc || '', sink: fixed.sink || '', feeBps: fixed.feeBps ?? 100, bond: fixed.bond || '10000000', window: fixed.window || 7200, ruling: fixed.ruling || 259200, arbiter: fixed.arbiter || '',
  token: TOKEN, site: SITE, x: X_URL, gh: GH_URL, ...extra, ...(process.env.DEV_KEY && !MAINNET ? { devKey: process.env.DEV_KEY } : {}) });

const outView = (id) => { const d = known(id) || unknown(id); return { id, title: d.title, sides: d.sides, kind: d.kind || 'binary', fallback: !!d.fallback, hl: hlMid(id, 0), live: isLive(id), ...snapOf(id) }; };
export function marketsView() {
  const groups = mirror.catalog.groups.map((g) => ({ key: g.key, title: g.title, category: g.category, expiry: g.expiry, question: g.question, outcomes: g.outcomes.map(outView) }));
  // markets used here that Hyperliquid has already settled: the ones still holding money first, then the latest
  const gone = chain.listed.filter((id) => !isLive(id) && known(id)).reverse().sort((a, b) => (snapOf(b).backing !== '0') - (snapOf(a).backing !== '0')).slice(0, 60);
  const settledList = gone.map((id) => { const d = known(id); return { key: 'o' + id, title: fullTitle(d), category: d.category, expiry: d.expiry, question: null, settled: true, outcomes: [outView(id)] }; });
  return { at: mirror.at, midsAt: mirror.midsAt, chainAt: chain.at, block: chain.block, hlError: mirror.error, chainError: chain.error, groups, settled: settledList };
}
const lvl = (x) => [Number(x.px), Number(x.sz)];
const hlBook = (id) => l2(id, 2500, async () => { if (!spare(2)) return null; try { const r = await hl({ type: 'l2Book', coin: '#' + id * 10 }, { timeout: 6000 }); return r && r.levels ? { bids: r.levels[0].slice(0, 12).map(lvl), asks: r.levels[1].slice(0, 12).map(lvl) } : null; } catch { return null; } });
const hlCandles = (id) => candles(id, 60_000, async () => { if (!spare(25)) return []; try { const end = Date.now(), r = await hl({ type: 'candleSnapshot', req: { coin: '#' + id * 10, interval: '15m', startTime: end - 3 * 86400_000, endTime: end } }, { timeout: 8000 }); return Array.isArray(r) ? r.map((k) => [k.t, Number(k.c)]) : []; } catch { return []; } });

export const marketView = (id, fresh) => markets(id, fresh ? -1 : FRESH, async () => {
  const d = await describe(id), live = isLive(id);
  const [on, hb, cd, hlValue] = await Promise.all([
    book ? readMany([[book, 'depth', [id, true, 16]], [book, 'depth', [id, false, 16]], [oracle, 'reports', [id]], [book, 'snapshot', [id, ZERO]]]) : null,
    live ? hlBook(id) : null, live ? hlCandles(id) : [], live ? null : hlResult(id),
  ]);
  if (on && (chain.snaps.has(id) || live)) chain.snaps.set(id, snapToObj(on[3]));
  if (on) await readBookLog().catch(() => {});
  const lv = (r) => (r ? r[0].map((p, i) => [Number(p), r[1][i].toString()]) : []), rep = on && on[2], group = mirror.catalog.groups.find((g) => g.outcomes.includes(id));
  return { ...outView(id), ...(on ? snapToObj(on[3]) : {}), title: d.title, sides: d.sides, rules: d.rules || '', category: d.category, expiry: d.expiry, venue: d.venue || '', questionTitle: d.questionTitle || '', unknown: !!d.unknown,
    hlValue, hlSide1: hlMid(id, 1), hlBook: hb, candles: cd, bids: lv(on && on[0]), asks: lv(on && on[1]),
    report: rep ? { status: Number(rep[0]), value: Number(rep[1]), counter: Number(rep[2]), at: Number(rep[3]), reporter: rep[4], challenger: rep[5] } : null,
    siblings: group && group.outcomes.length > 1 ? group.outcomes.map((o) => { const v = outView(o); return { id: o, title: v.title, hl: v.hl, bid: v.bid, ask: v.ask, last: v.last }; }) : [],
    fills: on ? Number(on[3][5]) : 0, trades: await stamp((perMarket.get(id) || []).slice(-30).reverse()) };
});

const asked = new Map();
/** What Hyperliquid settled an outcome at, in millionths, or null. Lets anyone report or challenge from the market page. */
async function hlResult(id) {
  const k = knownResult(id); if (k) return k.value;
  if (Date.now() - (asked.get(id) || 0) < 20_000 || !spare(20)) return null; if (asked.size > 5000) asked.clear(); asked.set(id, Date.now());
  const r = await resultOf(id); return r ? r.value : null;
}

const byMoney = (a, b) => Number(isLive(b)) - Number(isLive(a)) || Number(BigInt(snapOf(b).backing) - BigInt(snapOf(a).backing));
export const accountView = (who, fresh) => accounts(who, fresh ? -1 : FRESH, async () => {
  if (indexed) await readBookLog().catch(() => {}); else { await readFixed(); await refreshListed(Number(await book.marketCount())); }
  const [cash, orderIds, wallet, allowance, owed] = await readMany([[book, 'cash', [who]], [book, 'ordersOf', [who]], [erc20(fixed.usdc), 'balanceOf', [who]], [erc20(fixed.usdc), 'allowance', [who, BOOK]], [oracle, 'owed', [who]]]);
  // the markets this address has touched; until the events are read, the markets anyone has used
  const mine = (indexed ? [...(touched.get(who.toLowerCase()) || [])] : [...chain.listed]).sort(byMoney).slice(0, 600), ids = [...orderIds].slice(-400).map(Number);
  const [snaps, os] = await Promise.all([readMany(mine.map((id) => [book, 'snapshot', [id, who]])), readMany(ids.map((id) => [book, 'orders', [id]]))]);
  const positions = [], orders = [];
  for (let i = 0; i < mine.length; i++) { const r = snaps[i], id = mine[i]; if (r[8] === 0n && r[9] === 0n) continue;
    const d = await describe(id); positions.push({ id, title: fullTitle(d), sides: d.sides, live: isLive(id), side0: r[8].toString(), side1: r[9].toString(), status: Number(r[6]), value: Number(r[7]), bid: Number(r[0]), ask: Number(r[1]), last: Number(r[2]), hl: hlMid(id, 0) }); }
  for (let i = 0; i < ids.length; i++) { const o = os[i], id = Number(o[5]); if (o[0] === ZERO) continue; // filled between the two reads
    const d = await describe(id); orders.push({ id: ids[i], market: id, title: fullTitle(d), sides: d.sides, amount: o[1].toString(), price: Number(o[2]), isBid: o[3], shares: o[4] }); }
  return { address: who, cash: cash.toString(), wallet: wallet.toString(), allowance: allowance.toString(), owed: owed.toString(), positions, orders };
});
export const tradesView = async (n = 60) => (await stamp(tape.slice(-n).reverse())).map((t) => { const d = known(t.market) || unknown(t.market); return { ...t, title: fullTitle(d), sides: d.sides }; });
export const statsView = () => ({ live: !!book && !!chain.at, block: chain.block, markets: mirror.catalog.outcomes.size, questions: mirror.catalog.groups.filter((g) => g.question !== null).length, used: chain.listed.length, ...chain.totals, hlAt: mirror.at, chainAt: chain.at });

// ------------------------------------------------------------------ the gap board: what each side costs here against Hyperliquid's price for it
export const allOutcomes = () => mirror.catalog.groups.flatMap((g) => g.outcomes.map(outView).filter((o) => !o.fallback).map((o) => ({ group: g, o, title: g.outcomes.length > 1 ? g.title + ': ' + o.title : g.title })));
