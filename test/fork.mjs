// The contracts with the real USDC: a private copy of Ink taken at its latest block, where Circle's token, its
// proxy and its rules are the live ones. The public RPC is only read; every transaction stays on this machine.
//   node test/fork.mjs
import { ethers } from 'ethers';
import { deployAll, startAnvil, U, USDC, RPC, DEFAULTS } from '../scripts/lib.mjs';
import { BOOK_ABI, ORACLE_ABI, ERC20_ABI, QFACTORY_ABI, ACCOUNT_ABI } from '../client/abi.js';
import { makeQ } from '../client/quantum.js';

let n = 0; const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } n++; if (process.env.VERBOSE) console.log('ok', n, m); };
const PORT = +(process.env.PORT || 8397), S = U, LIVE = process.env.RPC_URL || RPC, YES = 0, NO = 1, M = 71348; // any outcome id will do

// ---- the live chain, read only
const live = new ethers.JsonRpcProvider(LIVE, 57073, { staticNetwork: true, batchMaxCount: 1 });
const head = await live.getBlockNumber(), gasPrice = BigInt(await live.send('eth_gasPrice', []));
// Gelato's public endpoint answers log ranges of 1,000 blocks, and Ink makes one block a second
const logs = []; for (let to = head; to > head - 10000 && logs.length < 3000; to -= 1000) logs.push(...(await live.getLogs({ address: USDC, topics: [ethers.id('Transfer(address,address,uint256)')], fromBlock: to - 999, toBlock: to })));
const seen = [...new Set(logs.map((l) => ethers.getAddress('0x' + l.topics[2].slice(26))))].slice(0, 400), bal = new ethers.Interface(ERC20_ABI);
const mc = new ethers.Contract('0xcA11bde05977b3631167028862bE2a173976CA11', ['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])'], live);
const held = await mc.aggregate3(seen.map((a) => ({ target: USDC, allowFailure: true, callData: bal.encodeFunctionData('balanceOf', [a]) })));
let holder = ''; for (const [i, a] of seen.entries()) if (BigInt(held[i].returnData) > 5_000n * U && (await live.getCode(a)) === '0x') { holder = a; break; }
ok(holder, 'a wallet that holds USDC on Ink');

// ---- a private copy of it
const anvil = await startAnvil(PORT, 57073, LIVE); process.on('exit', anvil.stop);
const p = new ethers.JsonRpcProvider(anvil.url, 57073, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 }), tx = async (x) => (await x).wait();
const people = {}; for (const k of ['deployer', 'alice', 'bob', 'carol', 'arbiter', 'sink']) { const w = new ethers.NonceManager(ethers.Wallet.createRandom(p)); w.at = await w.getAddress(); await p.send('anvil_setBalance', [w.at, '0xde0b6b3a7640000']); people[k] = w; }
const { deployer, alice, bob, carol, arbiter, sink } = people, usdc = new ethers.Contract(USDC, [...ERC20_ABI, 'function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)'], p);
ok((await usdc.symbol()) === 'USDC' && Number(await usdc.decimals()) === 6, 'the collateral is USDC with six decimals');
const d = await deployAll(deployer, { usdc: USDC, arbiter: arbiter.at, sink: sink.at }), book = new ethers.Contract(d.book, BOOK_ABI, p), oracle = new ethers.Contract(d.oracle, ORACLE_ABI, p);
ok((await book.usdc()) === USDC && (await oracle.bond()) === DEFAULTS.bond && (await book.oracle()) === d.oracle, 'deployed against the live token');
await p.send('anvil_impersonateAccount', [holder]); await p.send('anvil_setBalance', [holder, '0xde0b6b3a7640000']); const giver = await p.getSigner(holder);
for (const w of [alice, bob, carol]) await tx(usdc.connect(giver).transfer(w.at, 1000n * U)); ok((await usdc.balanceOf(alice.at)) === 1000n * U, 'a transfer of USDC arrives whole, with nothing taken off');

const solvent = async () => (await usdc.balanceOf(d.book)) === (await book.totalCash()) + (await book.totalBacking()) + (await book.totalLocked());
const used = []; const act = async (label, who, fn, args, c = book) => { const t = await c.connect(who)[fn](...args), rc = await t.wait(); used.push([label, rc.gasUsed, c.target, t.data]); ok(await solvent(), `the book holds exactly what it owes after: ${label}`); return rc; };
const refuses = async (who, fn, args, why, c = book) => { try { await (await c.connect(who)[fn](...args)).wait(); return false; } catch (e) { who.reset(); return (e.reason || e.shortMessage || e.message).includes(why); } };

// ---- every way to trade, with real USDC moving
for (const w of [alice, bob, carol]) await tx(usdc.connect(w).approve(d.book, 1000n * U));
await act('order that waits', alice, 'place', [M, true, false, 600, 50n * S, 0, 40]);
await act('order that trades, two buyers', bob, 'place', [M, false, false, 600, 50n * S, 0, 40]);
ok((await book.sharesOf(M, YES, alice.at)) === 50n * S && (await book.sharesOf(M, NO, bob.at)) === 50n * S && (await usdc.balanceOf(alice.at)) === 970n * U, 'a dollar became one share of each side');
await act('second order that waits', alice, 'place', [M, false, true, 700, 20n * S, 0, 40]);
await act('order that trades, shares change hands', carol, 'place', [M, true, false, 700, 20n * S, 1, 40]); ok((await book.sharesOf(M, YES, carol.at)) === 20n * S, 'shares changed hands');
await act('sell order that waits', carol, 'place', [M, false, true, 550, 20n * S, 0, 40]);
await act('order that trades, two sellers', bob, 'place', [M, true, true, 550, 20n * S, 0, 40]); ok((await book.sharesOf(M, NO, bob.at)) === 30n * S && (await book.totalBacking()) === 30n * U, 'two sellers retired a pair');
await act('cancel', alice, 'place', [M, true, false, 100, 10n * S, 0, 40]); used.pop(); const mine = await book.ordersOf(alice.at); await act('cancel', alice, 'cancel', [mine[0]]);
await act('split', carol, 'split', [M, 100n * S]); await act('merge', carol, 'merge', [M, 40n * S]); await act('deposit', carol, 'deposit', [25n * U]); await act('withdraw', carol, 'withdraw', [10n * U]);

// ---- an account with hash keys, funded with real USDC
const Q = makeQ(ethers), seed = ethers.randomBytes(32), levels = await Q.tree(seed, 0, 3), f = new ethers.Contract(d.qfactory, QFACTORY_ABI, p), acct = await f.addressOf(Q.rootOf(levels), 3);
await act('open a quantum-safe account', bob, 'create', [Q.rootOf(levels), 3], f); await tx(usdc.connect(giver).transfer(acct, 100n * U));
const calls = [{ to: USDC, data: usdc.interface.encodeFunctionData('approve', [d.book, 40n * U]) }, { to: d.book, data: book.interface.encodeFunctionData('place', [M, true, false, 400, 100n * S, 0, 40]) }], A = new ethers.Contract(acct, ACCOUNT_ABI, p);
await act('order from a quantum-safe account', alice, 'execute', [calls, 0, Q.sign(seed, 0, 0, Q.digest(57073, acct, 0, 0, calls)), Q.path(levels, 0)], A);
ok((await book.ordersOf(acct)).length === 1 && (await usdc.balanceOf(acct)) === 60n * U, 'one signature approved USDC and placed the order');

// ---- settlement, with real bonds
for (const w of [alice, bob]) await tx(usdc.connect(w).approve(d.oracle, 100n * U));
await act('report a result', alice, 'report', [M, 1_000_000], oracle); ok((await usdc.balanceOf(d.oracle)) === DEFAULTS.bond, 'the bond is in the oracle');
ok((await refuses(carol, 'place', [M, true, false, 500, 5n * S, 0, 40], 'settling')) && (await refuses(alice, 'finalize', [M], 'window open', oracle)), 'trading is closed and the window is open');
await p.send('evm_increaseTime', [7201]); await p.send('evm_mine', []); await act('make it final', bob, 'finalize', [M], oracle);
for (const w of [alice, bob, carol]) if ((await book.sharesOf(M, YES, w.at)) + (await book.sharesOf(M, NO, w.at)) > 0n) await act('redeem', w, 'redeem', [M]);
ok((await book.totalBacking()) === 0n, 'every share was paid'); await act('collect a bond', alice, 'collect', [], oracle);
await act('report a result', alice, 'report', [M + 1, 0], oracle); await act('challenge', bob, 'challenge', [M + 1, 1_000_000], oracle); await act('rule', arbiter, 'rule', [M + 1, 1_000_000], oracle);
ok((await oracle.owed(bob.at)) === 2n * DEFAULTS.bond, 'the right side of a challenge receives both bonds'); await act('collect a bond', bob, 'collect', [], oracle); ok((await usdc.balanceOf(d.oracle)) === 0n, 'the oracle keeps nothing');
for (const w of [alice, bob, carol, sink]) { const c = await book.cash(w.at); if (c > 0n) await act('withdraw', w, 'withdraw', [c]); }
ok((await usdc.balanceOf(d.book)) === 40n * U, 'all that is left in the book is the order of the quantum-safe account');

// ---- what each action costs on Ink right now: gas to run it, and the fee for posting it to Ethereum, which OP Stack
// chains take from the balance outside the gas
const gpo = new ethers.Interface(['function getL1Fee(bytes) view returns (uint256)']), tip = BigInt(await live.send('eth_maxPriorityFeePerGas', [])), said = new Set();
const eth = Number((await (await fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"allMids"}' })).json()).ETH);
console.log(`gas ${ethers.formatUnits(gasPrice, 'gwei')} gwei with a tip of ${ethers.formatUnits(tip, 'gwei')}, ETH $${eth}, block ${head}`);
for (const [label, g, to, data] of used) {
  if (said.has(label)) continue; said.add(label);
  const unsigned = ethers.Transaction.from({ type: 2, chainId: 57073, nonce: 40, gasLimit: (g * 14n) / 10n, maxFeePerGas: gasPrice * 3n + tip, maxPriorityFeePerGas: tip, to, data }).unsignedSerialized;
  const l1 = BigInt(await live.call({ to: '0x420000000000000000000000000000000000000F', data: gpo.encodeFunctionData('getL1Fee', [unsigned]) })), all = g * gasPrice + l1;
  console.log(`${label.padEnd(42)} ${g.toLocaleString('en-US').padStart(10)} gas + ${l1.toLocaleString('en-US').padStart(14)} wei to post   ${((Number(all) / 1e18) * eth * 100).toFixed(3)}¢`);
}
console.log(`fork: ${n} checks passed with the real USDC`); anvil.stop(); process.exit(0);
