// Quantum-safe accounts, end to end on a local chain with Hyperliquid's live data: the JavaScript signer against
// the contract's verifier, then a real trade on the book from an account that only a hash signature can move.
//   node test/quantum.mjs
import { ethers } from 'ethers';
import { makeQ } from '../client/quantum.js';
import { ACCOUNT_ABI, QFACTORY_ABI, ERC20_ABI, BOOK_ABI } from '../client/abi.js';
import { checks, fails, get, startStack } from './stack.mjs';

const ok = checks(), Q = makeQ(ethers), H = 4, GAS = { gasLimit: 3_000_000n };
const { market, cfg, stop } = await startStack();
try {
  ok(ethers.isAddress(cfg.qfactory), 'the server names the account factory');
  const provider = new ethers.JsonRpcProvider(cfg.rpcUrl, cfg.chainId, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 250 });
  const courier = new ethers.NonceManager(new ethers.Wallet(cfg.devKey, provider)), eoa = await courier.getAddress();
  const factory = new ethers.Contract(cfg.qfactory, QFACTORY_ABI, courier), usdc = new ethers.Contract(cfg.usdc, ERC20_ABI, courier);
  const bookI = new ethers.Interface(BOOK_ABI), ercI = new ethers.Interface(ERC20_ABI), accI = new ethers.Interface(ACCOUNT_ABI);

  // the account: its address is fixed by its first key set
  const seed = ethers.randomBytes(32); let epoch = 0, levels = await Q.tree(seed, 0, H);
  const root = Q.rootOf(levels), addr = await factory.addressOf(root, H);
  await (await factory.create(root, H)).wait();
  ok((await provider.getCode(addr)) !== '0x', 'the account is deployed at the predicted address');
  const code = await provider.getCode(addr); await (await factory.create(root, H)).wait();
  ok((await provider.getCode(addr)) === code, 'opening it a second time changes nothing');
  const acct = new ethers.Contract(addr, ACCOUNT_ABI, courier);
  ok((await acct.root()) === root && Number(await acct.keysLeft()) === 16, 'it holds the root and sixteen keys');
  await (await usdc.transfer(addr, 1000_000000n)).wait();

  const sign = (i, calls, s = seed) => Q.sign(s, epoch, i, Q.digest(cfg.chainId, addr, epoch, i, calls));
  const run = async (calls, opt = {}) => {
    const i = opt.key ?? Number(await acct.next());
    ok((await acct.digest(i, calls)) === Q.digest(cfg.chainId, addr, epoch, i, calls), 'the signer and the contract agree on the message');
    const rc = await (await acct.execute(calls, i, opt.sig || sign(i, calls), Q.path(levels, i), GAS)).wait();
    const ev = rc.logs.map((l) => { try { return accI.parseLog(l); } catch { return null; } }).find((p) => p && p.name === 'Executed');
    return { ok: ev.args.ok, gas: Number(rc.gasUsed), index: Number(ev.args.index) };
  };
  const refused = async (calls, i, sig) => { const r = await fails(() => acct.execute.staticCall(calls, i, sig, Q.path(levels, i), GAS)); return r; };
  const pay = (to, v) => [{ to: cfg.usdc, data: ercI.encodeFunctionData('transfer', [to, v]) }];

  // one signature: approve the book and buy 100 of side 0 at the best offer
  const cost = (100_000000n * BigInt(market.ask)) / 1000n, fee = (100_000000n * BigInt(Math.min(market.ask, 1000 - market.ask)) * BigInt(cfg.feeBps)) / 10_000_000n;
  const buy = await run([{ to: cfg.usdc, data: ercI.encodeFunctionData('approve', [cfg.book, cost + fee]) }, { to: cfg.book, data: bookI.encodeFunctionData('place', [market.id, true, false, market.ask, 100_000000n, 1, 40]) }]);
  ok(buy.ok && buy.index === 0 && buy.gas < 1_500_000, `the account bought on the book (gas ${buy.gas})`);
  let a = await get('/api/account/' + addr), pos = a.positions.find((p) => p.id === market.id);
  ok(pos && pos.side0 === '100000000', 'the account holds 100 shares');
  ok((await get('/api/account/' + eoa)).positions.length === 0, 'the courier holds nothing');

  // what cannot move it
  const steal = pay(eoa, 1_000000n);
  ok(await fails(() => acct.run.staticCall(steal)), 'run is closed to the courier'); ok(await fails(() => acct.rotate.staticCall(root, H)), 'so is rotate');
  ok(await refused(steal, 1, sign(1, steal, ethers.randomBytes(32))), 'a signature from another seed is refused');
  const bent = sign(1, steal); bent[5] = ethers.hexlify(ethers.randomBytes(32)); ok(await refused(steal, 1, bent), 'a damaged signature is refused');
  ok(await refused(pay(eoa, 2_000000n), 1, sign(1, steal)), 'a signature over other calls is refused');
  ok(await refused(steal, 2, sign(1, steal)), 'a signature by another key is refused');
  ok(await refused(steal, 0, sign(0, steal)), 'a spent key cannot sign again');
  ok(Number(await acct.next()) === 1, 'and none of it spent a key');

  // a batch that fails spends its key and moves nothing
  const before = await usdc.balanceOf(addr), fail = await run(pay(eoa, 10n ** 12n));
  ok(!fail.ok && fail.index === 1 && (await usdc.balanceOf(addr)) === before && Number(await acct.next()) === 2, 'a failed batch spends the key and nothing else');

  // a signature that went missing: sign the next batch with a later key, and the missing one dies with the keys in between
  const lost = pay(eoa, 500_000000n), lostSig = sign(2, lost), later = await run(pay(eoa, 1_000000n), { key: 4 });
  ok(later.ok && later.index === 4 && Number(await acct.next()) === 5, 'a later key signs and retires the ones before it');
  ok(await refused(lost, 2, lostSig), 'the missing signature is worthless now');

  // sell, withdraw from the book, send the dollars out
  const sell = await run([{ to: cfg.book, data: bookI.encodeFunctionData('place', [market.id, false, true, 1, 100_000000n, 1, 40]) }]); ok(sell.ok, 'the account sold its shares');
  a = await get('/api/account/' + addr); ok(!a.positions.length && BigInt(a.cash) > 0n, 'the proceeds are in its book balance');
  const had = await usdc.balanceOf(addr), out = await run([{ to: cfg.book, data: bookI.encodeFunctionData('withdraw', [BigInt(a.cash)]) }, ...pay(eoa, 50_000000n)]);
  ok(out.ok && (await usdc.balanceOf(addr)) === had + BigInt(a.cash) - 50_000000n, 'withdrawn from the book and 50 USDC sent out');

  // go to the last key: it can only install a new set
  ok((await run(pay(eoa, 1_000000n), { key: 14 })).ok && Number(await acct.keysLeft()) === 1, 'one key left');
  ok(await refused(steal, 15, sign(15, steal)), 'the last key refuses anything but a new key set');
  const levels2 = await Q.tree(seed, 1, H), root2 = Q.rootOf(levels2);
  ok((await run([{ to: addr, data: accI.encodeFunctionData('rotate', [root2, H]) }])).ok, 'the last key installs the next set');
  ok(Number(await acct.epoch()) === 1 && Number(await acct.keysLeft()) === 16 && (await acct.root()) === root2, 'key set 1 is in place');
  const old = sign(5, steal); epoch = 1; levels = levels2; ok(await refused(steal, 5, old), 'a signature from the old set means nothing in the new one');
  ok((await run(pay(eoa, 1_000000n))).ok, 'the new set signs');
  console.log(`quantum: ${ok.n} checks passed`);
} catch (e) { console.error(e.message, e.cause?.code || e.cause?.message || ''); process.exitCode = 1; } finally { stop(); }
process.exit();
