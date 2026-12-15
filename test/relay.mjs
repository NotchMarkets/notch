// Trading with no wallet, end to end on a local chain with Hyperliquid's live data: the agent kit makes a
// quantum-safe account, NOTCH's relay carries every signed batch, and the relay can do nothing but carry.
//   node test/relay.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { Agent } from '../agent/notch-agent.mjs';
import { makeQ } from '../client/quantum.js';
import { ERC20_ABI, ACCOUNT_ABI, ACCOUNT_CODEHASH } from '../client/abi.js';
import { ROOT, BASE, checks, get, startStack } from './stack.mjs';

const ok = checks(), Q = makeQ(ethers), H = 5, ercI = new ethers.Interface(ERC20_ABI);
const post = async (body) => { const r = await fetch(BASE + '/api/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { code: r.status, ...(await r.json()) }; };
const { market, cfg, stop } = await startStack({ RELAY_PER_MIN: '9', RELAY_CREATES_PER_DAY: '2', RELAY_TRIES_PER_MIN: '200' });
try {
  ok(ethers.isAddress(cfg.relay) && cfg.relay !== cfg.keeper, 'the server runs a relay and names its address');
  const provider = new ethers.JsonRpcProvider(cfg.rpcUrl, cfg.chainId, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 250 });
  const dev = new ethers.NonceManager(new ethers.Wallet(cfg.devKey, provider)), usdg = new ethers.Contract(cfg.usdg, ERC20_ABI, dev);
  const art = JSON.parse(readFileSync(path.join(ROOT, 'contracts/out/HashAccount.sol/HashAccount.json'), 'utf8'));
  ok(ethers.keccak256(art.deployedBytecode.object) === ACCOUNT_CODEHASH, 'the code hash the relay checks is the built account');

  // an agent with no wallet: keys made here, account created by the relay
  const ag = new Agent({ url: BASE, file: null }), made = await ag.create(H);
  ok(ethers.isAddress(made.address) && made.hash && (await provider.getCode(made.address)) !== '0x', 'the relay created the account');
  ok(ethers.keccak256(await provider.getCode(made.address)) === ACCOUNT_CODEHASH, 'and it runs the account code');
  const again = await post({ op: 'create', root: Q.rootOf(Q.unpack(ag.state.trees[0])), height: H });
  ok(again.code === 200 && again.existed && again.address === made.address, 'creating it twice returns the same account');
  const list = (await (await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json()).result.tools.map((t) => t.name);
  ok(['get_quantum_account', 'create_quantum_account', 'relay_quantum_calls'].every((t) => list.includes(t)) && list.length === 11, 'eleven tools, three for accounts with no wallet');
  await (await usdg.transfer(made.address, 1000_000000n)).wait();

  // buy: approval and order in one signature, carried by the relay
  const buy = await ag.buy(market.id, 'yes', market.ask / 10, 100, true);
  ok(buy.hash && buy.key === 0, 'the agent bought through the relay with key 0');
  let st = await ag.status(), pos = st.positions.find((p) => p.market === market.id);
  ok(pos && Object.values(pos).includes(100), 'the account holds 100 shares');
  ok(st.keys_left === 2 ** H - 1, 'one key spent for the approval and the order together');
  ok((await get('/api/account/' + cfg.relay)).positions.length === 0, 'the relay holds no position');
  const rc = await provider.getTransactionReceipt(buy.hash); ok(rc.from.toLowerCase() === cfg.relay.toLowerCase(), 'the relay paid the gas');

  // what the relay will not carry
  const acct = new ethers.Contract(made.address, ACCOUNT_ABI, provider), seed = ethers.getBytes(ag.state.seed), levels = Q.unpack(ag.state.trees[0]);
  const signed = (index, calls, twist) => { const sig = Q.sign(seed, 0, index, Q.digest(cfg.chainId, made.address, 0, index, calls)); if (twist) sig[9] = ethers.hexlify(ethers.randomBytes(32)); return { op: 'execute', account: made.address, index, calls, sig, path: Q.path(levels, index) }; };
  const pay = (to, v) => [{ to: cfg.usdg, data: ercI.encodeFunctionData('transfer', [to, v]) }], out1 = pay(cfg.relay, 1_000000n);
  let r = await post(signed(1, out1, true)); ok(r.code === 400 && /refused that signature/.test(r.error), 'a damaged signature is refused');
  r = await post(signed(1, [{ to: cfg.relay, data: '0x' }])); ok(r.code === 400 && /only carries/.test(r.error), 'a call to an outside address is refused');
  r = await post({ ...signed(1, out1), calls: pay(cfg.relay, 999_000000n) }); ok(r.code === 400 && /refused that signature/.test(r.error), 'a signature does not cover calls it did not sign');
  r = await post({ ...signed(1, out1), account: cfg.book }); ok(r.code === 400 && /not a NOTCH/.test(r.error), 'an address that is not an account is refused');
  r = await post({ ...signed(1, out1), account: ethers.Wallet.createRandom().address }); ok(r.code === 400 && /no account/.test(r.error), 'an address with no code is refused');
  r = await post(signed(0, out1)); ok(r.code === 409 && /spent/.test(r.error), 'a spent key is refused');
  for (const [what, o] of [['no index', { index: undefined }], ['a short signature', { sig: ['0x'] }], ['a bad path', { path: ['0x12'] }], ['no calls', { calls: [] }], ['seven calls', { calls: Array(7).fill(out1[0]) }], ['a bad account', { account: 'me' }]]) { r = await post({ ...signed(1, out1), ...o }); ok(r.code === 400, what + ' is refused'); }
  ok(Number(await acct.next()) === 1, 'and none of that spent a key');
  r = await post(signed(1, pay(cfg.relay, 10n ** 13n))); ok(r.code === 400 && /nothing was sent/.test(r.error), 'a signed batch that would fail is not sent');
  r = await post(signed(1, out1)); ok(r.code === 409 && /already signed/.test(r.error), 'a key that has signed one batch is not accepted for another');
  const twice = signed(2, [{ to: cfg.usdg, data: ercI.encodeFunctionData('approve', [cfg.book, 5n]) }]), [x, y] = await Promise.all([post(twice), post(twice)]);
  ok(x.code === 200 && y.code === 200 && x.hash === y.hash && (x.again || y.again), 'a batch that arrives twice is sent once'); await provider.waitForTransaction(x.hash); ok(Number(await acct.next()) === 3, 'and the key before it is retired');
  ag.state.used[0] = 2; // this test signed with keys 1 and 2 behind the agent's back

  // sell, withdraw to the account, send the dollars out
  const sell = await ag.sell(market.id, 'yes', 0.1, 100, true); ok(sell.hash && sell.key === 3, 'the agent sold');
  st = await ag.status(); ok(st.usdg_in_book > 0 && !st.positions.find((p) => p.market === market.id && Object.values(p).includes(100)), 'the proceeds are in the book');
  ok(/would fail/.test(await ag.withdraw(st.usdg_in_book + 1000).then(() => '', (e) => e.message)) && (ag.state.used[0] === 3), 'a batch that cannot work is caught before anything is signed');
  await ag.withdraw(st.usdg_in_book); const to = ethers.Wallet.createRandom().address, bal = await usdg.balanceOf(made.address);
  ok(bal > 900_000000n, 'the dollars are back in the account');
  await ag.send(Number(bal) / 1e6, to); ok((await usdg.balanceOf(to)) === bal && (await usdg.balanceOf(made.address)) === 0n, 'and out to any address, all without a wallet');

  // the relay meters each account, and each caller who opens accounts
  let limited = false, i = ag.state.used[0] + 1; for (; i < 20 && !limited; i++) { r = await post(signed(i, [{ to: cfg.usdg, data: ercI.encodeFunctionData('approve', [cfg.book, BigInt(i + 1)]) }])); if (r.code === 429) limited = true; else { if (r.code !== 200) throw new Error('approve ' + i + ' was not carried: ' + r.error); await provider.waitForTransaction(r.hash); } }
  ok(limited, 'an account that sends too fast is told to wait');
  r = await post({ op: 'create', root: '0x12', height: 8 }); ok(r.code === 400, 'a bad root is refused'); r = await post({ op: 'create', root: ethers.id('a'), height: 30 }); ok(r.code === 400, 'so is a bad height');
  const two = await Promise.all([1, 2].map(() => post({ op: 'create', root: ethers.id('a'), height: 8 }))), second = two[0].hash;
  ok(two.every((x) => x.code === 200 && x.hash === second && x.address === two[0].address), 'a second account opens, and asking twice at once sends one transaction');
  r = await post({ op: 'create', root: ethers.id('b'), height: 8 }); ok(r.code === 429, 'the third from one place waits until tomorrow');
  await provider.waitForTransaction(second); r = await post({ op: 'create', root: ethers.id('a'), height: 8 }); ok(r.code === 200 && r.existed && r.address === two[0].address, 'asking for one that exists is always answered');
  ok((await get('/api/stats')).relayed >= 7, 'the stats count what the relay carried');

  // a set that runs out is replaced on the way
  const small = new Agent({ url: BASE, file: null, state: { ...ag.state, used: { 0: 2 ** H - 2 } } });
  const last = await new Promise((res) => setTimeout(res, 61_000)).then(() => small.sign([{ to: cfg.usdg, data: ercI.encodeFunctionData('approve', [cfg.book, 1n]) }]));
  ok(last.key_set === 1 && last.key === 0 && Number(await acct.epoch()) === 1, 'an agent at its last key installs the next set and goes on');
  console.log(`relay: ${ok.n} checks passed`);
} catch (e) { console.error(e.message, e.cause?.code || e.cause?.message || ''); process.exitCode = 1; } finally { stop(); }
process.exit();
