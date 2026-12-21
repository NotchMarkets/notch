// Reading from and writing to the chain: a paced RPC provider, batched reads through Multicall3, an event reader that
// finds its own chunk size, and a sender that never leaves a gap in its nonces.
import { ethers } from 'ethers';
import { BOOK_ABI, ORACLE_ABI, ERC20_ABI } from '../client/abi.js';
import { RPC_URLS, CHAIN_ID, MAINNET, BOOK, ORACLE, num, sleep } from './config.js';

// The public endpoints are rate limited, so requests start RPC_GAP_MS apart and a refusal is retried more slowly.
// With several RPC addresses, a refusal moves on to the next one first, and the first is asked again a minute later.
const GAP = num('RPC_GAP_MS', MAINNET ? 150 : 0), TRIES = 4;
class PacedProvider extends ethers.JsonRpcProvider {
  #slot = 0; #at = 0; #moved = 0;
  async _send(payload) {
    const now = Date.now(), at = Math.max(now, this.#slot); this.#slot = at + GAP; if (at > now) await sleep(at - now);
    if (this.#at % RPC_URLS.length && Date.now() - this.#moved > 60_000) this.#at = 0;
    let last;
    for (let i = 0; i < Math.max(TRIES, RPC_URLS.length); i++) {
      try {
        const r = await fetch(RPC_URLS[this.#at % RPC_URLS.length], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(25_000) });
        if (!r.ok) throw new Error('RPC answered ' + r.status);
        const j = await r.json(), all = Array.isArray(j) ? j : [j];
        if (all.some((x) => x.error && (x.error.code === 429 || /too many requests|rate limit/i.test(x.error.message || '')))) throw new Error('the RPC is rate limiting');
        return all;
      } catch (e) { last = e; this.#at++; this.#moved = Date.now(); if (RPC_URLS.length === 1 || i >= RPC_URLS.length - 1) await sleep(300 * 2 ** Math.min(i, 3)); }
    }
    throw last;
  }
}
export const provider = new PacedProvider(RPC_URLS[0], CHAIN_ID, { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1 });
export const book = BOOK && ORACLE ? new ethers.Contract(BOOK, BOOK_ABI, provider) : null;
export const oracle = BOOK && ORACLE ? new ethers.Contract(ORACLE, ORACLE_ABI, provider) : null;
export const erc20 = (at) => new ethers.Contract(at, ERC20_ABI, provider);

const MC_ADDR = '0xcA11bde05977b3631167028862bE2a173976CA11', mc = new ethers.Contract(MC_ADDR, ['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])'], provider);
let hasMc = null;
/** Read many view functions at once: calls = [[contract, 'fn', args?], ...]. One eth_call per 120 where Multicall3 exists. */
export async function readMany(calls) {
  if (!calls.length) return [];
  if (hasMc === null) hasMc = (await provider.getCode(MC_ADDR)) !== '0x';
  const out = [];
  if (!hasMc) { for (let i = 0; i < calls.length; i += 40) out.push(...(await Promise.all(calls.slice(i, i + 40).map(([c, fn, args = []]) => c[fn](...args))))); return out; }
  const parts = []; for (let i = 0; i < calls.length; i += 120) parts.push(calls.slice(i, i + 120));
  const done = await Promise.all(parts.map((part) => mc.aggregate3(part.map(([c, fn, args = []]) => ({ target: c.target, allowFailure: false, callData: c.interface.encodeFunctionData(fn, args) })))));
  parts.forEach((part, k) => part.forEach(([c, fn], j) => { const d = c.interface.decodeFunctionResult(fn, done[k][j].returnData); out.push(d.length === 1 ? d[0] : d); }));
  return out;
}

/**
 * Follow every event of one contract from `from` on. Each call to next(head) reads up to `steps` ranges and hands the
 * parsed events over in order. A range the RPC refuses shrinks; a range it answers grows, up to LOG_RANGE blocks. Ink
 * makes one block a second. Its public endpoints answer ranges of 10,000 blocks (QuickNode) and 1,000 (Gelato).
 */
const RANGE = num('LOG_RANGE', MAINNET ? 10_000 : 2_000_000);
export function follow(contract, from, onEvent, { steps = 25, max = RANGE } = {}) {
  let at = Math.max(0, from), size = Math.min(max, MAINNET ? 10_000 : 5_000);
  return {
    get block() { return at - 1; },
    async next(head) {
      for (let i = 0; i < steps && at <= head; i++) {
        const to = Math.min(head, at + size - 1); let logs;
        try { logs = await provider.getLogs({ address: contract.target, fromBlock: at, toBlock: to }); }
        catch (e) { if (size <= 100) throw e; size = Math.max(100, Math.floor(size / 4)); continue; }
        for (const l of logs) { const ev = contract.interface.parseLog(l); if (ev) onEvent(ev, l); }
        at = to + 1; if (logs.length < 2_000) size = Math.min(max, size * 2);
      }
      return at > head; // true when there is nothing left to read
    },
  };
}

const GPO = '0x420000000000000000000000000000000000000F', gpoI = new ethers.Interface(['function getL1FeeUpperBound(uint256 size) view returns (uint256)']);
let l1 = { at: 0, size: 0, v: 0n };
/**
 * What Ink charges, in wei, for posting a transaction of `size` bytes to Ethereum: the most it can be. OP Stack chains
 * take it from the sender's balance on top of the gas, so it never goes into a gas limit. Zero on a local chain.
 */
export async function l1Fee(size) {
  if (!MAINNET) return 0n;
  if (Date.now() - l1.at > 15_000 || l1.size !== size) { try { l1 = { at: Date.now(), size, v: gpoI.decodeFunctionResult('getL1FeeUpperBound', await provider.call({ to: GPO, data: gpoI.encodeFunctionData('getL1FeeUpperBound', [size]) }))[0] }; } catch {} }
  return l1.v;
}

let price = { at: 0, v: 0n }, tipNow = { at: 0, v: 0n };
export async function gasPrice() { if (Date.now() - price.at > 15_000) price = { v: BigInt(await provider.send('eth_gasPrice', [])), at: Date.now() }; return price.v; }
/** The priority fee the node suggests: a thousandth of a gwei on Ink in December 2026. Zero where the node has none. */
async function tip() { if (Date.now() - tipNow.at > 15_000) tipNow = { v: BigInt((await provider.send('eth_maxPriorityFeePerGas', []).catch(() => null)) || 0), at: Date.now() }; return tipNow.v; }

/**
 * One key, one transaction at a time, in the order they were asked for. The nonce is only taken once the chain has
 * accepted the transaction, so a refused one leaves no gap behind it. Ink, like other OP Stack chains, puts the higher
 * priority fee first, so the sender offers the tip the node suggests and caps the fee at three times the gas price on top.
 */
export class Sender {
  #w; #q = Promise.resolve(); #nonce = null;
  constructor(key) { this.#w = new ethers.Wallet(key); this.address = this.#w.address; }
  /** Sign and send. Resolves to { hash, wait() } once the chain has taken it; rejects if it refuses. */
  send(to, data, { gasLimit } = {}) { const run = () => this.#go(to, data, gasLimit), p = this.#q.then(run, run); this.#q = p.catch(() => {}); return p; }
  /** Call a contract function and wait until it is mined. */
  async call(c, fn, args = [], opts) { const tx = await this.send(c.target, c.interface.encodeFunctionData(fn, args), opts); return tx.wait(); }
  async #go(to, data, gasLimit, again = true) {
    gasLimit ??= ((await provider.estimateGas({ from: this.address, to, data })) * 14n) / 10n; // throws with the revert reason
    if (this.#nonce === null) this.#nonce = await provider.getTransactionCount(this.address, 'pending');
    const t = await tip(), raw = await this.#w.signTransaction({ type: 2, chainId: CHAIN_ID, to, data, value: 0n, nonce: this.#nonce, gasLimit, maxFeePerGas: (await gasPrice()) * 3n + t, maxPriorityFeePerGas: t });
    const hash = ethers.keccak256(raw);
    try { await provider.send('eth_sendRawTransaction', [raw]); this.#nonce++; }
    catch (e) {
      this.#nonce = null; // ask the chain again next time
      // the answer can get lost after the chain took the transaction: look before calling it refused
      if (!/already known|already imported/i.test(reason(e)) && !(await provider.send('eth_getTransactionByHash', [hash]).catch(() => null))) {
        if (again && /nonce/i.test(reason(e))) return this.#go(to, data, gasLimit, false); // another process used this key: take the new nonce
        throw e;
      }
    }
    return { hash, wait: (ms) => mined(hash, ms) };
  }
}
/** Wait for a receipt. Throws when the transaction reverted or did not land in time. */
export async function mined(hash, ms = 90_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(MAINNET ? 700 : 120)) {
    const rc = await provider.send('eth_getTransactionReceipt', [hash]).catch(() => null); if (!rc) continue;
    if (BigInt(rc.status) !== 1n) throw new Error('the transaction reverted: ' + hash); return rc;
  }
  throw new Error('not mined in time: ' + hash);
}
/** The shortest true reason an ethers error carries. */
export const reason = (e) => e?.reason || e?.revert?.args?.[0] || e?.shortMessage || e?.info?.error?.message || e?.message || String(e);
