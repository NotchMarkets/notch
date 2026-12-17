// Reading from and writing to the chain: a paced RPC provider, batched reads through Multicall3, an event reader that
// finds its own chunk size, and a sender that never leaves a gap in its nonces.
import { ethers } from 'ethers';
import { BOOK_ABI, ORACLE_ABI, ERC20_ABI } from '../client/abi.js';
import { RPC_URLS, CHAIN_ID, MAINNET, BOOK, ORACLE, num, sleep } from './config.js';

// The public endpoint is rate limited, so requests start RPC_GAP_MS apart and a refusal is retried more slowly.
// With several RPC addresses, a refusal moves on to the next one first.
const GAP = num('RPC_GAP_MS', MAINNET ? 100 : 0), TRIES = 4;
class PacedProvider extends ethers.JsonRpcProvider {
  #slot = 0; #at = 0;
  async _send(payload) {
    const now = Date.now(), at = Math.max(now, this.#slot); this.#slot = at + GAP; if (at > now) await sleep(at - now);
    let last;
    for (let i = 0; i < Math.max(TRIES, RPC_URLS.length); i++) {
      try {
        const r = await fetch(RPC_URLS[this.#at % RPC_URLS.length], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(25_000) });
        if (!r.ok) throw new Error('RPC answered ' + r.status);
        const j = await r.json(), all = Array.isArray(j) ? j : [j];
        if (all.some((x) => x.error && (x.error.code === 429 || /too many requests|rate limit/i.test(x.error.message || '')))) throw new Error('the RPC is rate limiting');
        return all;
      } catch (e) { last = e; this.#at++; if (RPC_URLS.length === 1 || i >= RPC_URLS.length - 1) await sleep(300 * 2 ** Math.min(i, 3)); }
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
 * parsed events over in order. A range the RPC refuses shrinks; a range it answers grows. Elysium makes about six
 * blocks a second and its public endpoint answers ranges of millions of blocks, up to ten thousand events at a time.
 */
export function follow(contract, from, onEvent, { steps = 25, max = 2_000_000 } = {}) {
  let at = Math.max(0, from), size = MAINNET ? 500_000 : 5_000;
  return {
    get block() { return at - 1; },
    async next(head) {
      for (let i = 0; i < steps && at <= head; i++) {
        const to = Math.min(head, at + size - 1); let logs;
        try { logs = await provider.getLogs({ address: contract.target, fromBlock: at, toBlock: to }); }
        catch (e) { if (size <= 2_000) throw e; size = Math.max(2_000, Math.floor(size / 4)); continue; }
        for (const l of logs) { const ev = contract.interface.parseLog(l); if (ev) onEvent(ev, l); }
        at = to + 1; if (logs.length < 2_000) size = Math.min(max, size * 2);
      }
      return at > head; // true when there is nothing left to read
    },
  };
}

const NODE_IF = '0x00000000000000000000000000000000000000C8', nodeI = new ethers.Interface(['function gasEstimateL1Component(address to, bool contractCreation, bytes data) payable returns (uint64 gasEstimateForL1, uint256 baseFee, uint256 l1BaseFeeEstimate)']);
/** Gas a transaction needs on top of its execution to pay for posting its data to HyperEVM, the chain Elysium settles to. Zero on a local chain. */
export async function l1Gas(to, data) {
  if (!MAINNET) return 0n;
  try { return nodeI.decodeFunctionResult('gasEstimateL1Component', await provider.call({ to: NODE_IF, data: nodeI.encodeFunctionData('gasEstimateL1Component', [to, false, data]) }))[0]; } catch { return 400_000n; }
}

let price = { at: 0, v: 0n };
export async function gasPrice() { if (Date.now() - price.at > 15_000) price = { v: BigInt(await provider.send('eth_gasPrice', [])), at: Date.now() }; return price.v; }

/**
 * One key, one transaction at a time, in the order they were asked for. The nonce is only taken once the chain has
 * accepted the transaction, so a refused one leaves no gap behind it. Elysium, like other Arbitrum chains, orders by
 * arrival and takes no tips, so the priority fee is zero and the cap is three times the current gas price.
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
    const raw = await this.#w.signTransaction({ type: 2, chainId: CHAIN_ID, to, data, value: 0n, nonce: this.#nonce, gasLimit, maxFeePerGas: (await gasPrice()) * 3n, maxPriorityFeePerGas: 0n });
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
