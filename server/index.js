// NOTCH server: serves the site, mirrors Hyperliquid's outcome list and prices, reads the book and the oracle from the
// chain, and runs the keeper and the relay when it is given their keys. It holds no user funds and keeps no ledger.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { gzip as gzipCb, brotliCompress, constants } from 'node:zlib';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ethers } from 'ethers';
import { book, gasPrice, l1Fee, reason } from './chain.js';
import { mirror, chain, fixed, refreshCatalog, refreshMids, refreshChain, readBookLog, savePast, config, marketsView, marketView, accountView, tradesView, statsView } from './state.js';
import { keeper, arbiter, keeperRun, notes } from './keeper.js';
import { relay, checkRelay, relayCreate, relayExecute, bad } from './relay.js';
import { mcp, mcpHttp, bodyOf, TOOLS } from './mcp.js';
import { clientIp, allow, RATE } from './net.js';
import { CLIENT, PORT, MAINNET, CHAIN_ID, NETWORK, PUBLIC_RPC, BOOK, SITE, num, sleep, log } from './config.js';

// ------------------------------------------------------------------ loops
/** Run `fn` now and then every `ms`, never twice at once. When it resolves to true the next run follows after `soon`. */
function every(fn, ms, soon = ms) {
  const run = async () => { let again = false; try { again = (await fn()) === true; } catch (e) { log(fn.name, 'failed:', reason(e)); } setTimeout(run, again ? soon : ms).unref?.(); };
  return run();
}
await every(refreshCatalog, num('HL_META_MS', 60_000)); // resolves after the first run, so the site starts with its markets
every(refreshMids, num('HL_MIDS_MS', 5000));
await every(async function chainLoop() { await refreshChain(); await readBookLog(); savePast(); }, num('CHAIN_MS', MAINNET ? 10_000 : 2500));
every(checkRelay, num('RELAY_CHECK_MS', 60_000));
if (keeper || arbiter) every(keeperRun, num('KEEPER_MS', MAINNET ? 30_000 : 4000), num('KEEPER_SOON_MS', MAINNET ? 5000 : 500));

// ------------------------------------------------------------------ answers
const gzip = promisify(gzipCb), brotli = promisify(brotliCompress), takes = (req, enc) => new RegExp('\\b' + enc + '\\b').test(String(req.headers['accept-encoding'] || ''));
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' };
async function json(req, res, code, body) {
  let out = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); const h = { ...SAFE, 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' };
  if (out.length > 1400 && takes(req, 'gzip')) { out = await gzip(out, { level: 5 }); h['content-encoding'] = 'gzip'; h.vary = 'accept-encoding'; }
  res.writeHead(code, { ...h, 'content-length': out.length }); res.end(out);
}
// the market list is the same for everyone and large, so it is put together once a second at most
let list = { at: 0, v: '' }; const marketList = () => { if (Date.now() - list.at > 900) list = { at: Date.now(), v: JSON.stringify(marketsView()) }; return list.v; };
/** Gas the first order in a market takes, the dearest common order (130,000 to 230,000 is usual, test/fork.mjs), and about its size in bytes for the fee to post it to Ethereum. */
const ORDER_GAS = 340_000, ORDER_BYTES = 300, sayCents = (c) => (c < 1 ? Math.max(c, 0.01).toFixed(2) + '¢' : c < 100 ? Math.round(c) + '¢' : '$' + (c / 100).toFixed(2));
const needBook = () => { if (!book) bad('the contracts are not deployed on this chain yet', 503); if (!fixed.done) bad('the chain is not answering yet', 503); };

async function api(req, res, u, q) {
  const ip = clientIp(req);
  if (u === '/api/relay') {
    if (req.method !== 'POST') return json(req, res, 405, { error: 'POST { op: "create", root, height } or { op: "execute", account, index, calls, sig, path }', relay: relay.address });
    needBook(); const raw = await bodyOf(req, 40_000); if (raw === null) bad('too large', 413); let b; try { b = JSON.parse(raw); } catch { bad('send JSON'); }
    return json(req, res, 200, b?.op === 'create' ? await relayCreate(b, ip) : b?.op === 'execute' ? await relayExecute(b, ip) : bad('op must be create or execute'));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') bad('this address only answers GET', 405);
  if (u === '/api/config') return json(req, res, 200, config({ keeper: keeper?.address || '', relay: relay.address }));
  if (u === '/api/stats') return json(req, res, 200, { ...statsView(), keeper: !!keeper, relayed: relay.carried, agentCalls: mcp.calls, agentTools: TOOLS.length });
  if (u === '/api/markets') return json(req, res, 200, marketList());
  if (!allow('r:' + ip, RATE, 60e3)) bad('too many requests; try again in a minute', 429);
  const fresh = q.has('fresh') && allow('f:' + ip, 60, 60e3); // right after a transaction the app asks for a new reading
  if (u === '/api/trades') return json(req, res, 200, await tradesView());
  if (u === '/api/keeper') return json(req, res, 200, { address: keeper?.address || '', arbiter: !!arbiter, log: notes.slice(-40).reverse() });
  if (u === '/api/gas') { const wei = await gasPrice(), l1 = await l1Fee(ORDER_BYTES), eth = Number(mirror.mids.ETH) || null; return json(req, res, 200, { wei: wei.toString(), l1: l1.toString(), eth, order: MAINNET && eth ? sayCents(((ORDER_GAS * Number(wei) + Number(l1)) * eth) / 1e16) : null }); }
  let m;
  if ((m = /^\/api\/market\/(\d{1,12})$/.exec(u))) return json(req, res, 200, await marketView(Number(m[1]), fresh));
  if ((m = /^\/api\/account\/(0x[0-9a-fA-F]{40})$/.exec(u))) { needBook(); return json(req, res, 200, await accountView(ethers.getAddress(m[1].toLowerCase()), fresh)); }
  bad('not found', 404);
}

// ------------------------------------------------------------------ pages and files
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const PAGES = { '/': 'index.html', '/markets': 'markets.html', '/market': 'market.html', '/portfolio': 'portfolio.html', '/edge': 'edge.html', '/agents': 'agents.html', '/quantum': 'quantum.html', '/docs': 'docs.html' };
const origin = (req) => { if (SITE) return SITE; const h = String(req.headers.host || ''), ok = /^[A-Za-z0-9.-]{1,120}(:\d{1,5})?$/.test(h); return ok ? (/^(localhost|127\.|\[)/.test(h) ? 'http://' : 'https://') + h : 'http://localhost:' + PORT; };
const rpcOrigins = [PUBLIC_RPC].map((x) => { try { return new URL(x).origin; } catch { return ''; } }).filter(Boolean).join(' ');
/** Only the scripts written into our own pages may run: each inline one is named by its hash. */
const policy = (html) => { const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
  return `default-src 'none'; script-src 'self' ${hashes.join(' ')}; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self'; connect-src 'self' ${rpcOrigins}; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`; };
const packed = new Map(); // file + version + encoding -> compressed bytes
async function page(req, res, file, code = 200) {
  const ext = path.extname(file), type = TYPES[ext]; if (!type) throw new Error('no such type'); const st = await stat(file); if (!st.isFile()) throw new Error('not a file');
  let data = await readFile(file); const h = { ...SAFE, 'content-type': type, 'cache-control': /[\\/]vendor[\\/]/.test(file) ? 'public, max-age=604800' : 'no-cache' }; let tag = st.mtimeMs + ':' + st.size;
  if (ext === '.html') { const o = origin(req), s = data.toString('utf8').replaceAll('__ORIGIN__', o); data = Buffer.from(s); tag += o; h['content-security-policy'] = policy(s); h['x-frame-options'] = 'DENY'; }
  const etag = 'W/"' + createHash('sha1').update(tag).digest('base64url') + '"'; h.etag = etag; if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }
  const enc = data.length > 1400 && /text|javascript|json|svg/.test(type) ? (takes(req, 'br') ? 'br' : takes(req, 'gzip') ? 'gzip' : '') : '';
  if (enc) { const k = file + etag + enc; let z = packed.get(k); if (!z) { z = enc === 'br' ? await brotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }) : await gzip(data); if (packed.size > 300) packed.clear(); packed.set(k, z); } data = z; h['content-encoding'] = enc; h.vary = 'accept-encoding'; }
  res.writeHead(code, { ...h, 'content-length': data.length }); res.end(req.method === 'HEAD' ? undefined : data);
}

const server = http.createServer(async (req, res) => {
  let u = '/';
  try {
    const url = new URL(req.url, 'http://x'); u = decodeURIComponent(url.pathname);
    if (u === '/mcp') return await mcpHttp(req, res);
    if (u.startsWith('/api/')) return await api(req, res, u, url.searchParams);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, SAFE); return res.end(); }
    if (u === '/robots.txt') { res.writeHead(200, { ...SAFE, 'content-type': TYPES['.txt'] }); return res.end('User-agent: *\nDisallow: /api/\n'); }
    if (u.length > 1 && u.endsWith('/') && PAGES[u.slice(0, -1)]) { res.writeHead(301, { location: u.slice(0, -1) + url.search }); return res.end(); }
    const file = path.normalize(path.join(CLIENT, PAGES[u] || u.slice(1))); if (!file.startsWith(CLIENT + path.sep)) throw new Error('outside');
    await page(req, res, file);
  } catch (e) {
    if (res.headersSent) return res.end();
    if (u.startsWith('/api/')) { if (!e.http) log(u, 'failed:', reason(e)); return json(req, res, e.http || 502, { error: e.http ? e.message : (u === '/api/relay' ? 'the chain did not take it: ' : 'the chain did not answer: ') + reason(e) }).catch(() => res.end()); }
    try { await page(req, res, path.join(CLIENT, '404.html'), 404); } catch { if (!res.headersSent) res.writeHead(404, SAFE); res.end('not found'); }
  }
});
// idle connections stay open longer than the minute most load balancers keep them, so a reused one is never already closed
server.requestTimeout = 30_000; server.headersTimeout = 15_000; server.keepAliveTimeout = 65_000;
server.listen(PORT, () => log(`NOTCH on :${PORT} · ${NETWORK} (${CHAIN_ID}) · book ${BOOK || 'not deployed'} · keeper ${keeper?.address || 'off'} · arbiter ${arbiter ? 'on' : 'off'} · ${mirror.catalog.outcomes.size} outcomes mirrored${chain.error ? ' · chain: ' + chain.error : ''}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, async () => { savePast(); server.close(); await sleep(300); process.exit(0); });
process.on('unhandledRejection', (e) => log('unhandled:', reason(e)));
