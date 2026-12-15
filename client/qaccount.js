// A quantum-safe account in the browser: where its key lives and how a batch of calls gets signed and sent.
// The seed never leaves this browser. A connected wallet, or NOTCH's relay when there is no wallet, only carries
// the transaction and pays its gas.
import { ACCOUNT_ABI } from '/abi.js';
import { makeQ, nextKey, HEIGHT, CHAINS } from '/quantum.js';
const E = () => window.ethers; let Q; export const q = () => (Q ||= makeQ(E()));
export { HEIGHT, CHAINS };
const KEY = (chainId) => 'notch_q_' + chainId, USED = (c) => 'notch_qu_' + c.chainId + '_' + c.address.toLowerCase();
const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
/** { seed, address, on } for this chain, or null */
export const stored = (chainId) => { const v = read(KEY(chainId)); return v && /^0x[0-9a-f]{64}$/.test(v.seed) && v.address ? v : null; };
export const save = (chainId, v) => localStorage.setItem(KEY(chainId), JSON.stringify(v));
export const forget = (chainId) => localStorage.removeItem(KEY(chainId));

// the highest key of the current set that has signed anything in this browser
const usedIn = (ctx, epoch) => { const u = read(USED(ctx)); return u && u.epoch === epoch ? u.index : -1; };
const markUsed = (ctx, epoch, index) => { if (index > usedIn(ctx, epoch)) localStorage.setItem(USED(ctx), JSON.stringify({ epoch, index })); };
/** An account that arrives from a backup may have signed on another device a moment ago: leave the next keys alone. */
export const passOver = (ctx, epoch, next) => markUsed(ctx, epoch, next + 1);

/** The key tree of one key set. Deriving 256 keys takes a few seconds, so the tree (public values only) is kept. */
export async function treeFor(seed, epoch, height, tick) {
  const id = 'notch_qt_' + E().keccak256(E().concat([seed, E().toBeHex(epoch, 4), E().toBeHex(height, 4)])).slice(2, 26);
  try { const c = localStorage.getItem(id); if (c) return q().unpack(c); } catch {}
  const levels = await q().tree(E().getBytes(seed), epoch, height, tick);
  try { localStorage.setItem(id, q().pack(levels)); } catch {}
  return levels;
}
/** the most recent signature this browser made, for display */
export let last = null;
/** Ask NOTCH's relay to carry something. It pays the gas; it cannot change what was signed. */
export async function relay(body) { const r = await fetch('/api/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || 'The relay did not answer.'), { reason: j.error }); return j; }

const NODE = '0x00000000000000000000000000000000000000C8', NODE_ABI = ['function gasEstimateL1Component(address to, bool contractCreation, bytes data) payable returns (uint64 gasEstimateForL1, uint256 baseFee, uint256 l1BaseFeeEstimate)'];
/** Gas for posting a transaction's data to Ethereum, which Robinhood Chain charges on top of execution. Zero on a local chain. */
async function dataGas(prov, chainId, to, data) {
  if (chainId !== 4663) return 0n; const I = new (E().Interface)(NODE_ABI);
  try { return I.decodeFunctionResult('gasEstimateL1Component', await prov.call({ to: NODE, data: I.encodeFunctionData('gasEstimateL1Component', [to, false, data]) }))[0]; } catch { return 400000n; }
}
const oneAtATime = (fn) => (navigator.locks ? navigator.locks.request('notch-one-time-keys', fn) : fn());
const inner = (r) => { if (r && r.startsWith('0x08c379a0')) { try { return E().AbiCoder.defaultAbiCoder().decode(['string'], '0x' + r.slice(10))[0]; } catch {} } return 'The call failed inside the account.'; };

/**
 * Sign `calls` with one one-time key and send them through the connected wallet, or through the relay without one.
 * ctx = { courier, provider, chainId, address, seed }. Resolves to something with wait(), like a transaction.
 */
export async function exec(ctx, calls, tick) {
  const prov = ctx.courier ? ctx.courier.provider : ctx.provider, acct = new (E().Contract)(ctx.address, ACCOUNT_ABI, ctx.courier || prov), I = acct.interface;
  calls = calls.map((c) => ({ to: E().getAddress(c.to), data: c.data.toLowerCase() }));
  // Run the whole batch as the account before anything is signed: a batch that would fail is caught here, in the order
  // the calls will really run, and costs no key.
  const need = await prov.estimateGas({ from: ctx.address, to: ctx.address, data: I.encodeFunctionData('run', [calls]) });
  const rotating = calls.length === 1 && calls[0].to.toLowerCase() === ctx.address.toLowerCase();
  const p = await oneAtATime(async () => {
    const [next, epoch, height] = (await Promise.all([acct.next(), acct.epoch(), acct.height()])).map(Number), size = 2 ** height;
    const index = nextKey(next, usedIn(ctx, epoch), size, rotating), levels = await treeFor(ctx.seed, epoch, height, tick);
    markUsed(ctx, epoch, index); // written down before the signature exists, so it can never be forgotten after it left
    const d = q().digest(ctx.chainId, ctx.address, epoch, index, calls);
    return { index, epoch, height, size, digest: d, sig: q().sign(E().getBytes(ctx.seed), epoch, index, d), path: q().path(levels, index) };
  });
  let hash;
  if (ctx.courier) {
    const data = I.encodeFunctionData('execute', [calls, p.index, p.sig, p.path]);
    const gasLimit = 560000n + BigInt(p.height) * 9000n + (need * 14n) / 10n + (await dataGas(prov, ctx.chainId, ctx.address, data)) * 2n;
    hash = (await acct.execute(calls, p.index, p.sig, p.path, { gasLimit })).hash;
  } else hash = (await relay({ op: 'execute', account: ctx.address, index: p.index, calls, sig: p.sig, path: p.path })).hash;
  last = { index: p.index, epoch: p.epoch, size: p.size, bytes: CHAINS * 32, hash, digest: p.digest };
  return { hash, wait: async () => {
    const rc = await prov.waitForTransaction(hash, 1, 120000); if (!rc) throw new Error('The chain has not confirmed it yet. Check your portfolio in a moment.'); if (rc.status === 0) throw new Error('The transaction failed.');
    for (const l of rc.logs) { let ev = null; try { ev = I.parseLog(l); } catch {} if (ev && ev.name === 'Executed' && !ev.args.ok) { const reason = inner(ev.args.result); throw Object.assign(new Error(reason), { reason }); } }
    return rc; } };
}
