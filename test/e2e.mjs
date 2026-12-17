// End to end on a local chain: the real contracts, the real server and keeper, and a stand-in for
// Hyperliquid's info API so settlements can be triggered on demand.
import http from 'node:http';
import { ethers } from 'ethers';
import { deployAll, startAnvil, U } from '../scripts/lib.mjs';
import { BOOK_ABI, ORACLE_ABI, ERC20_ABI } from '../client/abi.js';

let n = 0; const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } n++; if (process.env.VERBOSE) console.log('ok', n, m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, what, ms = 20_000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) { console.error('FAIL timed out waiting for', what); process.exit(1); } await sleep(150); } };
const PORT = +(process.env.PORT || 8396), RPC = PORT + 1, S = 1_000_000n, BOND = 10n * U;

// ---- a stand-in Hyperliquid
const spec = (id, extra = {}) => ({ outcome: id, name: 'Recurring', description: `class:priceBinary|underlying:BTC|expiry:20301231-0000|targetPrice:${50000 + id}|period:1d`, sideSpecs: [{ name: 'Yes' }, { name: 'No' }], quoteToken: 'USDC', ...extra });
const H = { live: new Map([101, 102, 103, 104].map((id) => [id, spec(id)])), done: new Map(), mids: { 101: 0.6, 102: 0.33, 103: 0.5, 104: 0.2 } };
H.live.set(102, spec(102, { name: 'template:scalarPrice', description: 'high:45000|low:44000|perp:BTC|priceDescription:the BTC perp|seconds:90|time:20301231-0000', sideSpecs: [{ name: 'template:Long' }, { name: 'template:Short' }] }));
const settleOnHl = (id, fraction) => { H.done.set(id, { spec: H.live.get(id), settleFraction: fraction, details: 'test' }); H.live.delete(id); };
const hlServer = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c; const q = JSON.parse(b || '{}'); let out = null;
  if (q.type === 'outcomeMeta') out = { outcomes: [...H.live.values()], questions: [], deployers: [], feeScale: '1.0' };
  else if (q.type === 'outcomeTemplates') out = [{ id: 'scalarPrice', role: { standaloneOutcome: { sideNames: ['Long', 'Short'] } }, name: '{perp} from {low} to {high} at {time}', description: 'Long pays (price - {low}) / ({high} - {low}).' }];
  else if (q.type === 'allMids') { out = {}; for (const id of H.live.keys()) { out['#' + id * 10] = String(H.mids[id]); out['#' + (id * 10 + 1)] = String(1 - H.mids[id]); } }
  else if (q.type === 'l2Book') { const id = Number(q.coin.slice(1)) / 10; out = H.live.has(id) ? { coin: q.coin, time: Date.now(), levels: [[{ px: String(H.mids[id] - 0.01), sz: '100.0', n: 1 }], [{ px: String(H.mids[id] + 0.01), sz: '80.0', n: 1 }]] } : null; }
  else if (q.type === 'candleSnapshot') out = [];
  else if (q.type === 'settledOutcome') out = H.done.get(q.outcome) || null;
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
});
await new Promise((r) => hlServer.listen(0, '127.0.0.1', r)); const HLP = hlServer.address().port;

// ---- chain
const anvil = await startAnvil(RPC, 31337);
const done = (code) => { anvil.stop(); hlServer.close(); process.exit(code); };
process.on('exit', anvil.stop);
const provider = new ethers.JsonRpcProvider(anvil.url, 31337, { staticNetwork: true, cacheTimeout: -1 });
const hd = (i) => ethers.HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, `m/44'/60'/0'/0/${i}`);
const [deployer, alice, bob, sink, keeper, arb, mallory] = [0, 1, 2, 3, 4, 5, 6].map((i) => new ethers.NonceManager(hd(i).connect(provider)));
const addr = Object.fromEntries(await Promise.all(Object.entries({ alice, bob, sink, keeper, arb, mallory }).map(async ([k, v]) => [k, await v.getAddress()])));
const d = await deployAll(deployer, { usdc: null, arbiter: addr.arb, sink: addr.sink, window: 60, ruling: 600 });
const usdc = new ethers.Contract(d.usdc, [...ERC20_ABI, 'function mint(address,uint256)'], deployer), book = new ethers.Contract(d.book, BOOK_ABI, provider), oracle = new ethers.Contract(d.oracle, ORACLE_ABI, provider);
const tx = async (p) => (await p).wait();
for (const w of [alice, bob, keeper, mallory]) { await tx(usdc.mint(await w.getAddress(), 10_000n * U)); await tx(usdc.connect(w).approve(d.book, ethers.MaxUint256)); await tx(usdc.connect(w).approve(d.oracle, ethers.MaxUint256)); }
const bal = (who) => usdc.balanceOf(who), reverts = async (signer, call, why) => { try { await (await call(signer)).wait(); return false; } catch (e) { signer.reset(); return (e.reason || e.shortMessage || e.message || '').includes(why); } }; // reset: a refused call must not use up a nonce
const forward = async (sec) => { await provider.send('evm_increaseTime', [sec]); await provider.send('evm_mine', []); };
const solvent = async () => (await bal(d.book)) === (await book.totalCash()) + (await book.totalBacking()) + (await book.totalLocked());

// ---- server + keeper
Object.assign(process.env, { PORT: String(PORT), CHAIN_ID: '31337', RPC_URL: anvil.url, BOOK_ADDR: d.book, ORACLE_ADDR: d.oracle, QFACTORY_ADDR: d.qfactory, START_BLOCK: String(d.block), KEEPER_KEY: hd(4).privateKey, ARBITER_KEY: hd(5).privateKey, HL_API: `http://127.0.0.1:${HLP}`, HL_META_MS: '400', HL_MIDS_MS: '400', CHAIN_MS: '300', KEEPER_MS: '400', KEEPER_SOON_MS: '100', CHALLENGE_GRACE_S: '0', VIEW_MS: '0', RATE_PER_MIN: '0', EXPLORER: '', SITE_URL: '', X_URL: 'https://x.com/example' });
const _log = console.log; console.log = () => {}; await import('../server/index.js'); console.log = _log;
const get = async (p, opt) => { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, opt); return { status: r.status, headers: r.headers, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
// a path exactly as written: fetch would tidy up the dots before sending it
const raw = (p) => new Promise((r) => http.get({ host: '127.0.0.1', port: PORT, path: p }, (x) => { x.resume(); r(x.statusCode); }));

// 1. config and catalog
let r = await get('/api/config');
ok(r.status === 200 && r.body.book === d.book && r.body.oracle === d.oracle && r.body.usdc === d.usdc && r.body.feeBps === 100 && r.body.bond === String(BOND) && r.body.window === 60 && r.body.arbiter === addr.arb && r.body.sink === addr.sink && !r.body.devKey && r.body.gas === 'HYPE' && r.body.qfactory === d.qfactory && r.body.x === 'https://x.com/example', 'config');
r = await waitFor(async () => { const x = await get('/api/markets'); return x.body.groups?.length === 4 && x.body.groups[0].outcomes[0].hl !== null ? x : null; }, 'markets');
const g101 = r.body.groups.find((g) => g.outcomes[0].id === 101), g102 = r.body.groups.find((g) => g.outcomes[0].id === 102);
ok(g101.title === 'BTC at or above 50,101 on Dec 31, 2030 00:00 UTC?' && g101.outcomes[0].hl === 0.6 && g101.outcomes[0].sides.join() === 'Yes,No' && g101.outcomes[0].bid === 0, 'binary market mirrored');
ok(g102.title === 'BTC from 44,000 to 45,000 at Dec 31, 2030 00:00 UTC' && g102.outcomes[0].sides.join() === 'Long,Short' && g102.outcomes[0].kind === 'scalar', 'scalar market mirrored');

// 2. two buyers mint a pair
const a0 = await bal(addr.alice), b0 = await bal(addr.bob);
await tx(book.connect(alice).place(101, true, false, 600, 10n * S, 0, 40)); // alice bids 60c for Yes
r = await get('/api/market/101');
ok(r.body.bids.length === 1 && r.body.bids[0][0] === 600 && r.body.bids[0][1] === String(10n * S) && r.body.asks.length === 0 && r.body.hlBook.bids[0][0] === 0.59 && r.body.live && r.body.report.status === 0, 'resting bid shows in the market view next to the Hyperliquid book');
r = await get('/api/account/' + addr.alice);
ok(r.body.orders.length === 1 && r.body.orders[0].market === 101 && r.body.orders[0].isBid && !r.body.orders[0].shares && r.body.orders[0].price === 600 && r.body.wallet === String(a0 - 6n * U), 'account view lists the order');
await tx(book.connect(bob).place(101, false, false, 600, 10n * S, 0, 40)); // bob buys No at 40c
ok((await book.sharesOf(101, 0, addr.alice)) === 10n * S && (await book.sharesOf(101, 1, addr.bob)) === 10n * S, 'pair minted');
ok((await bal(addr.bob)) === b0 - 4n * U - 40_000n && (await book.cash(addr.sink)) === 40_000n, 'taker paid 40c a share plus 1% of 40c');
ok(await solvent(), 'solvent after mint');
r = await waitFor(async () => { const x = await get('/api/trades'); return x.body.length === 1 ? x : null; }, 'trade on the tape');
ok(r.body[0].market === 101 && r.body[0].price === 600 && r.body[0].amount === String(10n * S) && r.body[0].kind === 0 && r.body[0].taker === addr.bob && Math.abs(r.body[0].at - Date.now()) < 120e3, 'trade read from events, with its time');
r = await get('/api/account/' + addr.bob);
ok(r.body.positions.length === 1 && r.body.positions[0].id === 101 && r.body.positions[0].side1 === String(10n * S) && r.body.positions[0].side0 === '0' && r.body.orders.length === 0, 'position in the account view');

// 3. shares change hands at the resting price
await tx(book.connect(alice).place(101, false, true, 700, 4n * S, 0, 40)); // alice offers 4 Yes at 70c
await tx(book.connect(bob).place(101, true, false, 750, 4n * S, 1, 40)); // bob lifts, fill now only
ok((await book.cash(addr.alice)) === 2_800_000n && (await book.sharesOf(101, 0, addr.bob)) === 4n * S && (await book.sharesOf(101, 0, addr.alice)) === 6n * S, 'sold at 70c, credited in the book');
// bob now holds 4 Yes and 10 No: merge 4 pairs back into dollars
await tx(book.connect(bob).merge(101, 4n * S));
ok((await book.cash(addr.bob)) === 4n * U && (await book.totalBacking()) === 6n * U, 'merge returns one dollar a pair');
ok(await solvent(), 'solvent after transfers and merge');
r = await waitFor(async () => { const x = await get('/api/stats'); return x.body.trades === 2 && x.body.backing === String(6n * U) ? x : null; }, 'stats');
ok(r.body.live && r.body.markets === 4 && r.body.used === 1 && r.body.backing === String(6n * U) && r.body.volume === String(4n * U + 2_800_000n) && r.body.keeper, 'stats read from the chain');

// 4. Hyperliquid settles 101 to Yes: keeper reports, window passes, keeper finalizes, winners redeem
await tx(book.connect(alice).place(101, true, false, 100, 5n * S, 0, 40)); // a resting order left in the book
const k0 = await bal(addr.keeper);
settleOnHl(101, '1.0');
await waitFor(async () => Number((await oracle.reports(101))[0]) === 1, 'keeper report of 101');
let rep = await oracle.reports(101);
ok(Number(rep[1]) === 1_000_000 && rep[4] === addr.keeper && (await bal(addr.keeper)) === k0 - BOND, 'keeper reported 1.0 and posted the bond');
ok(await reverts(bob, (w) => book.connect(w).place(101, true, false, 500, S, 0, 40), 'settling'), 'trading closed once reported');
ok(await reverts(alice, (w) => book.connect(w).redeem(101), 'not final'), 'no redeem before final');
await forward(61);
await waitFor(async () => Number((await oracle.reports(101))[0]) === 3, 'keeper finalize of 101');
await waitFor(async () => (await bal(addr.keeper)) === k0, 'keeper collects its bond');
r = await waitFor(async () => { const x = await get('/api/market/101'); return x.body.status === 3 ? x : null; }, 'final in the API');
ok(r.body.value === 1_000_000 && !r.body.live && r.body.title === 'BTC at or above 50,101 on Dec 31, 2030 00:00 UTC?' && r.body.hlBook === null, 'settled market keeps its name');
r = await get('/api/markets'); ok(r.body.groups.length === 3 && r.body.settled.length === 1 && r.body.settled[0].outcomes[0].id === 101, 'moved to the settled list');
await tx(book.connect(alice).redeem(101)); await tx(book.connect(bob).redeem(101));
const openIds = [...(await book.ordersOf(addr.alice))]; ok(openIds.length === 1, 'one order still resting'); await tx(book.connect(alice).cancelMany(openIds));
ok((await book.cash(addr.alice)) === 2_800_000n + 6n * U && (await book.cash(addr.bob)) === 4n * U, 'Yes paid 1 USDC a share, No paid nothing, and the resting order (paid from the book balance) came back in full');
await tx(book.connect(alice).withdraw(await book.cash(addr.alice))); await tx(book.connect(bob).withdraw(await book.cash(addr.bob)));
ok((await book.totalBacking()) === 0n && (await book.totalLocked()) === 0n && (await book.totalCash()) === (await book.cash(addr.sink)) && (await solvent()), 'market fully paid out');
const fees1 = await book.cash(addr.sink);
ok((await bal(addr.alice)) + (await bal(addr.bob)) + fees1 === a0 + b0, 'no money created or lost');

// 5. a scalar outcome settles at a fraction
await tx(book.connect(alice).place(102, true, false, 330, 20n * S, 0, 40));
await tx(book.connect(bob).place(102, false, false, 330, 20n * S, 0, 40));
settleOnHl(102, '0.3275');
await waitFor(async () => Number((await oracle.reports(102))[0]) === 1, 'keeper report of 102');
ok(Number((await oracle.reports(102))[1]) === 327_500, 'fraction carried to six decimals');
await forward(61); await waitFor(async () => Number((await oracle.reports(102))[0]) === 3, 'final 102');
await tx(book.connect(alice).redeem(102)); await tx(book.connect(bob).redeem(102));
ok((await book.cash(addr.alice)) === 6_550_000n && (await book.cash(addr.bob)) === 13_450_000n, 'Long 32.75c a share, Short 67.25c a share');

// 6. an early report: challenged by the keeper, dismissed by the arbiter, market reopens
await tx(book.connect(alice).place(103, true, false, 500, 2n * S, 0, 40));
await tx(book.connect(bob).place(103, false, false, 500, 2n * S, 0, 40));
const m0 = await bal(addr.mallory), k1 = await bal(addr.keeper);
await tx(oracle.connect(mallory).report(103, 0)); // Hyperliquid has not settled 103
await waitFor(async () => Number((await oracle.reports(103))[0]) === 0 && (await bal(addr.keeper)) === k1 + BOND / 2n, 'challenge, dismissal and collection');
ok((await bal(addr.mallory)) === m0 - BOND && (await oracle.owed(addr.mallory)) === 0n && (await oracle.owed(addr.sink)) === BOND / 2n, 'the early reporter lost the bond: half to the challenger, half to the fee address');
await tx(book.connect(alice).place(103, true, false, 400, S, 0, 40)); ok(true, 'trading is open again');
r = await get('/api/keeper'); ok(r.body.address === addr.keeper && r.body.arbiter && r.body.log.some((l) => /dismissed an early report on outcome 103/.test(l.m)) && r.body.log.some((l) => /challenged the report on outcome 103/.test(l.m)), 'keeper log explains what happened');

// 6b. the same on a market nobody has used here, and on an id Hyperliquid has not listed yet: neither may be closed before it opens
H.live.set(105, spec(105)); H.mids[105] = 0.4;
for (const id of [105, 777_777]) {
  const k2 = await bal(addr.keeper);
  await tx(oracle.connect(mallory).report(id, 1_000_000));
  await waitFor(async () => Number((await oracle.reports(id))[0]) === 0 && (await bal(addr.keeper)) === k2 + BOND / 2n, 'an early report on unused outcome ' + id);
  ok(true, 'a report on unused outcome ' + id + ' does not stand');
}

// 6c. a right report by somebody else is left alone, finalized, and paid back
await tx(book.connect(alice).place(105, true, false, 400, S, 0, 40)); await tx(book.connect(bob).place(105, false, false, 400, S, 0, 40));
const k3 = await bal(addr.keeper), m2 = await bal(addr.mallory); settleOnHl(105, '1.0');
await tx(oracle.connect(mallory).report(105, 1_000_000)).catch(() => mallory.reset()); // the keeper may have been faster: either way the value is right
await sleep(1500); rep = await oracle.reports(105); ok(Number(rep[0]) === 1 && Number(rep[1]) === 1_000_000, 'nobody challenges a right report');
await forward(61); await waitFor(async () => Number((await oracle.reports(105))[0]) === 3, 'final 105');
if (rep[4] === addr.mallory) await tx(oracle.connect(mallory).collect());
await waitFor(async () => (await bal(addr.keeper)) === k3 && (await bal(addr.mallory)) === m2, 'every bond is back');
ok(true, 'a right report costs its reporter nothing');

// 6d. shares that were sent show up for the receiver
await tx(book.connect(bob).split(103, 3n * S)); await tx(book.connect(bob).transferShares(103, 0, addr.sink, 2n * S));
r = await get('/api/account/' + addr.sink); ok(r.body.positions.length === 1 && r.body.positions[0].id === 103 && r.body.positions[0].side0 === String(2n * S), 'a transfer is a position of the receiver');

// 7. a wrong value on a settled outcome: challenged, ruled, the truth wins
await tx(book.connect(alice).place(104, true, false, 200, 5n * S, 0, 40));
await tx(book.connect(bob).place(104, false, false, 200, 5n * S, 0, 40));
const m1 = await bal(addr.mallory);
await tx(oracle.connect(mallory).report(104, 1_000_000)); settleOnHl(104, '0.0'); // Hyperliquid says side 1 won
await waitFor(async () => Number((await oracle.reports(104))[0]) === 3, 'ruling on 104');
ok(Number((await oracle.reports(104))[1]) === 0 && (await bal(addr.mallory)) === m1 - BOND && (await oracle.owed(addr.mallory)) === 0n, 'final value is Hyperliquid\'s, the wrong reporter is not repaid');
const cb = await book.cash(addr.bob), ca = await book.cash(addr.alice);
await tx(book.connect(bob).redeem(104)); await tx(book.connect(alice).redeem(104));
ok((await book.cash(addr.bob)) === cb + 5n * U && (await book.cash(addr.alice)) === ca, 'side 1 paid in full, side 0 paid nothing');
ok(await solvent(), 'solvent at the end');

// 8. edges of the API
r = await get('/api/market/999999'); ok(r.status === 200 && r.body.unknown && !r.body.live && r.body.title === 'Outcome 999999', 'unknown outcome id');
r = await get('/api/account/0x0000000000000000000000000000000000000001'); ok(r.status === 200 && r.body.cash === '0' && r.body.positions.length === 0, 'empty account');
r = await get('/api/account/nope'); ok(r.status === 404, 'bad address');
r = await get('/api/nope'); ok(r.status === 404, 'unknown route');
const pages = ['/', '/markets', '/market', '/portfolio', '/edge', '/agents', '/quantum', '/docs'];
for (const p of [...pages, '/abi.js', '/common.js']) { r = await get(p); ok(r.status === 200 && r.body.length > 500, 'serves ' + p); }
for (const p of pages) {
  r = await get(p); const csp = r.headers.get('content-security-policy') || ''; ok(!/__[A-Z]+__/.test(r.body) && r.headers.get('x-frame-options') === 'DENY' && /script-src 'self'/.test(csp) && !/script-src[^;]*unsafe/.test(csp), 'no placeholder left and only our own scripts may run on ' + p);
  ok(!/<[a-z][^>]*\son[a-z]+=/i.test(r.body) && !/(src|href)="https?:\/\/[^"]*\.(js|css|woff2?)/i.test(r.body), 'no inline handler and nothing loaded from elsewhere on ' + p);
}
const { SITE } = await import('../server/config.js'); // project.json's site when one is set, else the address the request came to
r = await get('/'); ok(r.body.includes(`property="og:image" content="${SITE || `http://127.0.0.1:${PORT}`}/og.png"`), 'the share image has a full address');
for (const p of ['/../server/index.js', '/..%2fserver%2findex.js', '/%2e%2e/package.json', '/..%5cpackage.json', '/vendor', '/%', '/../client/../package.json', '//etc/passwd']) ok([403, 404].includes(await raw(p)), 'nothing outside the client folder: ' + p);
r = await get('/missing-page'); ok(r.status === 404 && /<html/i.test(r.body), '404 page');
r = await get('/markets/'); ok(r.status === 200, 'a trailing slash is forgiven');
r = await get('/abi.js', { headers: { 'accept-encoding': 'br' } }); const tag = r.headers.get('etag'); ok(r.headers.get('content-encoding') === 'br' && tag, 'files are compressed');
r = await get('/abi.js', { headers: { 'if-none-match': tag } }); ok(r.status === 304, 'and answered with 304 when nothing changed');
r = await get('/api/market/101', { method: 'POST' }); ok(r.status === 405, 'reads are GET only');
r = await get('/api/relay', { method: 'POST', body: 'x'.repeat(50_000) }); ok(r.status === 413, 'an oversized body is refused');
r = await get('/api/gas'); ok(/^\d+$/.test(r.body.wei), 'gas price');

// 9. one key asked to send several times at once keeps its transactions in order, and a refused one leaves no gap
const { Sender } = await import('../server/chain.js'), se = new Sender(hd(7).privateKey); await tx(usdc.mint(se.address, 100n * U));
const pay = (v) => se.send(d.usdc, usdc.interface.encodeFunctionData('transfer', [addr.sink, v])), s0 = await bal(addr.sink);
const runs = await Promise.allSettled([pay(U), pay(1_000n * U), pay(2n * U), pay(3n * U)]);
ok(runs.map((x) => x.status).join() === 'fulfilled,rejected,fulfilled,fulfilled', 'the one that cannot pay is refused'); for (const x of runs) if (x.value) await x.value.wait();
ok((await bal(addr.sink)) === s0 + 6n * U && (await provider.getTransactionCount(se.address)) === 3, 'the others land in order');

// 10. the quoter: it follows the price, keeps to the number of markets it was given and leaves no old quote behind
const { startQuoter } = await import('../scripts/quoter.mjs'), qp = new ethers.JsonRpcProvider(anvil.url, 31337, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 50 }), qw = new ethers.NonceManager(hd(8).connect(qp)), qa = await qw.getAddress();
await tx(usdc.mint(qa, 1_000n * U));
const M = new Map([[201, 0.4], [202, 0.6], [203, 0.7]]), answer = async ({ type }) => (type === 'outcomeMeta' ? { outcomes: [...M.keys()].map((outcome) => ({ outcome })) } : Object.fromEntries([...M].map(([id, m]) => ['#' + id * 10, String(m)])));
const quotes = async () => { const out = {}; for (const id of await book.ordersOf(qa)) { const o = await book.orders(id); (out[Number(o.market)] ??= []).push([o.isBid ? 'bid' : 'ask', Number(o.price), Number(id)]); } return out; };
const prices = (x) => Object.entries(x).map(([m, os]) => m + ':' + os.map(([s, p]) => s + p).sort().join('/')).join(' ');
const bot = await startQuoter({ signer: qw, bookAddr: d.book, usdcAddr: d.usdc, hl: answer, markets: 2, size: 10n, spread: 20, everyMs: 1e9 });
const q1 = await quotes(); ok(prices(q1) === '202:ask620/bid580 203:ask720/bid680', 'two markets asked for, two quoted, both sides around the price: ' + prices(q1));
M.set(203, 0.75); await bot.round(); const q2 = await quotes();
ok(prices(q2) === '202:ask620/bid580 203:ask770/bid730' && q2[202].map(([, , id]) => id).sort().join() === q1[202].map(([, , id]) => id).sort().join(), 'a price that moved is quoted again, one that did not keeps its place in the queue');
M.delete(203); await bot.round(); const q3 = await quotes(); ok(prices(q3) === '201:ask420/bid380 202:ask620/bid580', 'an outcome that ended is let go and another takes its place');
M.set(202, 0.99); M.set(204, 0.5); await bot.round(); ok(prices(await quotes()) === '201:ask420/bid380', 'a price near the end of the range, or one nobody has traded at, is not quoted, and the old quote is taken back');
await bot.clear(); ok((await book.ordersOf(qa)).length === 0 && (await bal(qa)) + (await book.cash(qa)) === 1_000n * U && (await solvent()), 'stopping it takes every quote back, and no money went missing');

console.log(`e2e: ${n} checks passed`);
done(0);
