// Checks that need no chain: who a request comes from, limits, one-time keys, an agent that does not trust its server,
// and the whole site as it is before the contracts are deployed.
//   node test/unit.mjs
import http from 'node:http';
import { ethers } from 'ethers';
import { checks, fails, sleep } from './stack.mjs';

const ok = checks(), PORT = +(process.env.PORT || 8396);
// a Hyperliquid with one market, and an RPC that only knows the gas price
const stub = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c; const q = JSON.parse(b || '{}'); let out = null;
  if (q.jsonrpc) out = { jsonrpc: '2.0', id: q.id, result: q.method === 'eth_gasPrice' ? '0x1312d00' : null };
  else if (q.type === 'outcomeMeta') out = { outcomes: [{ outcome: 7, name: 'Recurring', description: 'class:priceBinary|underlying:BTC|expiry:20301231-0000|targetPrice:50000|period:1d', sideSpecs: [{ name: 'Yes' }, { name: 'No' }], quoteToken: 'USDC' }], questions: [] };
  else if (q.type === 'outcomeTemplates') out = [];
  else if (q.type === 'allMids') out = { '#70': '0.61', '#71': '0.39', ETH: '1517.5' };
  else if (q.type === 'l2Book') out = { levels: [[{ px: '0.6', sz: '5.0', n: 1 }], [{ px: '0.62', sz: '4.0', n: 1 }]] };
  else if (q.type === 'candleSnapshot') out = [];
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${stub.address().port}`;
for (const k of ['KEEPER_KEY', 'ARBITER_KEY', 'RELAYER_KEY', 'DEV_KEY', 'SITE_URL', 'X_URL', 'GH_URL', 'NOTCH_TOKEN', 'PUBLIC_RPC_URL', 'EXPLORER', 'NETWORK', 'RATE_PER_MIN']) delete process.env[k];
// "none" is not an address, so this is the site before deployment even after deployments/57073.json exists
Object.assign(process.env, { PORT: String(PORT), CHAIN_ID: '570730', RPC_URL: url, BOOK_ADDR: 'none', ORACLE_ADDR: 'none', QFACTORY_ADDR: 'none', HL_API: url, HL_MIDS_MS: '200', NETWORK: 'Ink', EXPLORER: 'https://explorer.inkonchain.com' });

// ---- who is calling
const { clientIp, allow } = await import('../server/net.js');
const ip = (xff, at, cf) => clientIp({ headers: { ...(xff ? { 'x-forwarded-for': xff } : {}), ...(cf ? { 'cf-connecting-ip': cf } : {}) }, socket: { remoteAddress: at } });
ok(ip('', '203.0.113.9') === '203.0.113.9', 'a direct caller is its socket');
ok(ip('', '::ffff:203.0.113.9') === '203.0.113.9', 'an IPv4 address in IPv6 clothes is IPv4');
ok(ip('198.51.100.4', '10.1.2.3') === '198.51.100.4', 'behind a platform proxy, the address the proxy added');
ok(ip('1.1.1.1, 198.51.100.4', '10.1.2.3') === '198.51.100.4', 'an address the caller wrote in front is not believed');
ok(ip('1.1.1.1, 198.51.100.4, 10.9.9.9', '10.1.2.3') === '198.51.100.4', 'private hops on the way are passed');
ok(ip('1.1.1.1', '203.0.113.9') === '203.0.113.9', 'a direct caller cannot name another address');
ok(ip('198.51.100.4, 172.68.5.5', '10.1.2.3', '198.51.100.4') === '198.51.100.4', 'through Cloudflare, the address Cloudflare names');
ok(ip('198.51.100.4', '10.1.2.3', '1.1.1.1') === '198.51.100.4', 'the Cloudflare header means nothing when the caller is not Cloudflare');
ok(ip('', '2001:db8:1:2:aaaa::1') === ip('', '2001:db8:1:2:bbbb:cccc:dddd:2') && ip('', '2001:db8:1:2::1') !== ip('', '2001:db8:1:3::1'), 'an IPv6 customer is its /64');
ok(ip('garbage, <script>', '203.0.113.9') === '203.0.113.9', 'garbage is ignored');
ok(allow('a', 2, 60) && allow('a', 2, 60) && !allow('a', 2, 60) && allow('b', 2, 60), 'a limit counts per key'); await sleep(80); ok(allow('a', 2, 60), 'and opens again'); ok(allow('a', 0, 60) && allow('a', 0, 60), 'zero means no limit');

// ---- one-time keys
const { pick } = await import('../scripts/quoter.mjs'), list = Array.from({ length: 320 }, (_, i) => [1000 - i, 0.4]), idsOf = (x) => x.map(([id]) => id);
ok([1, 2, 3, 4, 12, 24, 320].every((n) => pick(list, n).length === n && new Set(idsOf(pick(list, n))).size === n) && pick(list.slice(0, 3), 12).length === 3 && pick([], 5).length === 0, 'the quoter takes as many markets as it is told to, never more');
const again = idsOf(pick(list, 5, new Set([900, 800, 1])));
ok(again.length === 5 && again.includes(900) && again.includes(800) && !again.includes(1) && pick(list, 2, new Set([900, 800, 700])).length === 2, 'it keeps the markets it already quotes, and lets go of those that left the list');

const { nextKey, makeQ } = await import('../client/quantum.js'), Q = makeQ(ethers);
ok(nextKey(0, -1, 8, false) === 0 && nextKey(3, -1, 8, false) === 3, 'a fresh browser signs with the next key');
ok(nextKey(3, 3, 8, false) === 4 && nextKey(3, 5, 8, false) === 6 && nextKey(6, 2, 8, false) === 6, 'a key that has signed is passed over, even when its transaction never landed');
ok((await fails(() => nextKey(7, -1, 8, false))) && (await fails(() => nextKey(2, 6, 8, false))), 'the last key is kept for the next set');
ok(nextKey(3, 3, 8, true) === 4 && nextKey(7, 7, 8, true) === 7 && nextKey(2, 6, 8, true) === 7, 'a rotation may use the last key, twice if it has to');
const seed = ethers.getBytes(ethers.id('a seed for this test')), levels = await Q.tree(seed, 0, 2), root = Q.rootOf(levels), msg = ethers.id('a message');
/** what the contract does with a signature: finish the chains, hash the ends, climb the tree */
const climb = (leaf, d, sig, path) => { const n = Q.digits(d), u = new Uint8Array(67 * 32); for (let c = 0; c < 67; c++) u.set(Q.chain(ethers.getBytes(sig[c]), n[c], 15, leaf, c), c * 32); let x = ethers.keccak256(u), i = leaf; for (const p of path) { x = i & 1 ? ethers.keccak256(ethers.concat([p, x])) : ethers.keccak256(ethers.concat([x, p])); i >>= 1; } return x; };
for (const leaf of [0, 1, 2, 3]) ok(climb(leaf, msg, Q.sign(seed, 0, leaf, msg), Q.path(levels, leaf)) === root, 'a signature by key ' + leaf + ' leads to the root');
ok(climb(1, ethers.id('another message'), Q.sign(seed, 0, 1, msg), Q.path(levels, 1)) !== root && climb(2, msg, Q.sign(seed, 0, 1, msg), Q.path(levels, 2)) !== root, 'and not for another message or another key');
ok(Q.digits(msg).length === 67 && Q.digits('0x' + 'ff'.repeat(32)).slice(64).join() === '0,0,0' && Q.digits('0x' + '00'.repeat(32)).slice(64).join() === '3,12,0', 'the checksum runs the other way');
ok(Q.rootOf(Q.unpack(Q.pack(levels))) === root, 'a stored tree reads back');

// ---- an agent whose server lies to it
const { Agent } = await import('../agent/notch-agent.mjs'), { BOOK_ABI, ERC20_ABI } = await import('../client/abi.js');
const A = (n) => ethers.getAddress('0x' + String(n).repeat(40)), B = new ethers.Interface(BOOK_ABI), T = new ethers.Interface(ERC20_ABI), contracts = { book: A(1), usdc: A(2) };
const place = (o = {}) => { const v = { market: 7, bid: true, shares: false, price: 600, amount: 10_000000n, flags: 0, ...o }; return { to: o.to || A(1), data: B.encodeFunctionData('place', [v.market, v.bid, v.shares, v.price, v.amount, v.flags, 40]) }; }, approve = (to, amt) => ({ to: A(2), data: T.encodeFunctionData('approve', [to, amt]) });
const ask = async (transactions, args = ['buy', 7, 'yes', 60, 10]) => { const ag = new Agent({ url: 'http://localhost:1', file: null, state: { seed: ethers.hexlify(seed), address: A(3), height: 3, chainId: 570730, contracts, used: {}, trees: {} } }); let signed = null; ag.tool = async () => ({ transactions, summary: {} }); ag.sign = async (c) => { signed = c; return {}; }; try { await ag.order(...args); } catch (e) { return e.message; } return signed; };
ok(Array.isArray(await ask([place()])), 'the order it asked for is signed');
ok((await ask([approve(A(1), 6_040000n), place()])).length === 2, 'so is the approval the order needs');
for (const [what, txs] of [['another price', [place({ price: 990 })]], ['another market', [place({ market: 8 })]], ['the other side', [place({ bid: false })]], ['more shares', [place({ amount: 99_000000n })]], ['another contract', [place({ to: A(4) })]], ['an extra call', [place(), place()]], ['an approval to somebody else', [approve(A(4), 1n), place()]], ['an approval without a limit', [approve(A(1), ethers.MaxUint256), place()]], ['a transfer dressed as an approval', [{ to: A(2), data: T.encodeFunctionData('transfer', [A(4), 1n]) }, place()]], ['nothing', []]]) { const r = await ask(txs); ok(typeof r === 'string', 'the agent refuses ' + what); }
ok(Array.isArray(await ask([place({ bid: true, shares: true, price: 250 })], ['sell', 7, 'no', 75, 10])), 'selling the second side is a bid that pays with shares');

// ---- the site before the contracts are deployed
const say = console.log; console.log = () => {}; await import('../server/index.js'); console.log = say;
const call = async (p, opt) => { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, opt); return { code: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
for (let i = 0; i < 50 && (await call('/api/markets')).body.groups[0]?.outcomes[0].hl == null; i++) await sleep(100);
let r = await call('/api/config'); ok(r.body.book === '' && r.body.oracle === '' && r.body.relay === '' && r.body.keeper === '' && r.body.network === 'Ink' && r.body.explorer.startsWith('https://'), 'config says that nothing is deployed');
ok(r.body.site === '' || /^https:\/\//.test(r.body.site), 'the domain is empty until it is known');
r = await call('/api/markets'); ok(r.body.groups.length === 1 && r.body.groups[0].outcomes[0].hl === 0.61 && r.body.groups[0].outcomes[0].bid === 0, 'markets and prices are live');
r = await call('/api/market/7'); ok(r.code === 200 && r.body.hlBook.bids[0][0] === 0.6 && r.body.report === null && r.body.bids.length === 0, 'a market opens');
r = await call('/api/stats'); ok(r.body.live === false && r.body.markets === 1 && r.body.trades === 0 && r.body.backing === '0', 'stats claim nothing');
r = await call('/api/gas'); ok(r.body.wei === '20000000' && r.body.eth === 1517.5 && r.body.l1 === '0', 'gas, the fee for posting to Ethereum (none on a local chain) and the ETH price');
r = await call('/api/account/' + A(3)); ok(r.code === 503 && /not deployed/.test(r.body.error), 'accounts wait for the deployment');
r = await call('/api/relay', { method: 'POST', body: '{"op":"create"}' }); ok(r.code === 503, 'so does the relay');
r = await call('/api/trades'); ok(r.code === 200 && r.body.length === 0, 'no trades');
const tool = async (name, args) => { const x = await call('/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }); return x.body.result; };
ok(JSON.parse((await tool('search_markets', {})).content[0].text).count === 1 && (await tool('build_order', { address: A(3), market: 7, side: 'yes', action: 'buy', price_cents: 50, shares: 5 })).isError, 'agents can read and cannot order');
for (const p of ['/', '/markets', '/market?id=7', '/portfolio', '/edge', '/agents', '/quantum', '/docs']) { r = await call(p); ok(r.code === 200, 'serves ' + p); }
console.log(`unit: ${ok.n} checks passed`); process.exit(0);
