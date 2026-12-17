// A simple two-sided quoter: on the newest Hyperliquid outcomes and a few of the oldest it keeps one bid and one offer in the book,
// centred on Hyperliquid's mid price. It trades with its own wallet and its own USDC, like any other account.
// Give it a wallet nobody else uses: every open order of that wallet is treated as a quote, and Ctrl+C cancels them all.
//   QUOTER_KEY=0x… node scripts/quoter.mjs        (finds the book in deployments/<chainId>.json, or in BOOK_ADDR)
//   QUOTE_MARKETS=12 QUOTE_SIZE=50 QUOTE_SPREAD=20 QUOTE_MS=30000   outcomes, shares a side, tenths of a cent off the mid, pause between rounds
import { pathToFileURL } from 'node:url';
import { ethers } from 'ethers';
import { BOOK_ABI, ERC20_ABI } from '../client/abi.js';

const S = 1_000_000n;
/**
 * Which outcomes to quote, from a list of [id, mid] with the newest first. Never more than `n`. What is quoted already stays
 * until it ends or its price leaves the range; free places go to new ones, seven in ten to the newest and the rest to the oldest.
 */
export function pick(all, n, quoted = new Set()) {
  const kept = all.filter(([id]) => quoted.has(id)).slice(0, n), fresh = all.filter(([id]) => !quoted.has(id)), room = n - kept.length;
  const head = fresh.slice(0, Math.ceil(room * 0.7)), rest = fresh.slice(head.length);
  return [...kept, ...head, ...rest.slice(Math.max(0, rest.length - (room - head.length)))];
}

export async function startQuoter({ signer, bookAddr, usdcAddr, hl, markets = 24, size = 200n, spread = 15, everyMs = 15_000, log = () => {} }) {
  const me = await signer.getAddress(), book = new ethers.Contract(bookAddr, BOOK_ABI, signer), usdc = new ethers.Contract(usdcAddr, ERC20_ABI, signer);
  const why = (e) => e.reason || e.shortMessage || e.message;
  /** Send and wait. A refused call gives its nonce back, or every later one would wait for it. */
  const tx = async (make) => { let t; try { t = await make(); } catch (e) { signer.reset?.(); throw e; } return t.wait(); };
  if ((await usdc.allowance(me, bookAddr)) < 2n ** 200n) await tx(() => usdc.approve(bookAddr, ethers.MaxUint256));
  let busy = false, stopped = false;
  async function round() {
    if (busy || stopped) return; busy = true;
    try {
      const [meta, mids] = await Promise.all([hl({ type: 'outcomeMeta' }), hl({ type: 'allMids' })]);
      // outcomes with a real two-sided price on Hyperliquid: mostly the newest ones, plus some long-dated ones
      const all = meta.outcomes.map((o) => [o.outcome, Number(mids['#' + o.outcome * 10])]).filter(([, m]) => m > 0.03 && m < 0.97 && m !== 0.5).sort((a, b) => b[0] - a[0]);
      const open = new Map(); for (const id of (await book.ordersOf(me)).map(Number)) { const o = await book.orders(id), k = Number(o.market); if (!open.has(k)) open.set(k, []); open.get(k).push({ id, price: Number(o.price), isBid: o.isBid }); }
      const picks = pick(all, markets, new Set(open.keys())), wanted = new Set(picks.map(([id]) => id));
      // first take back what will not be refreshed: a quote nobody looks after trades at an old price
      for (const [market, os] of open) if (!wanted.has(market)) await tx(() => book.cancelMany(os.map((o) => o.id))).catch((e) => log(`cancel on ${market} failed: ${why(e)}`));
      for (const [market, mid] of picks) {
        if (stopped) break;
        const c = Math.round(mid * 1000), bid = Math.max(1, Math.min(998, c - spread)), ask = Math.min(999, Math.max(bid + 1, c + spread)), cur = open.get(market) || [], cb = cur.find((o) => o.isBid), ca = cur.find((o) => !o.isBid);
        if (cur.length === 2 && cb && ca && Math.abs(cb.price - bid) <= 2 && Math.abs(ca.price - ask) <= 2) continue; // close enough: leave the place in the queue
        try {
          if (cur.length) await tx(() => book.cancelMany(cur.map((o) => o.id)));
          // sell inventory where there is some, otherwise fund the quote with USDC
          const amount = size * S, [s0, s1] = await Promise.all([book.sharesOf(market, 0, me), book.sharesOf(market, 1, me)]);
          await tx(() => book.place(market, true, s1 >= amount, bid, amount, 0, 20)); await tx(() => book.place(market, false, s0 >= amount, ask, amount, 0, 20));
        } catch (e) { log(`quote on ${market} failed: ${why(e)}`); }
      }
    } catch (e) { log('quoter round failed: ' + why(e)); }
    busy = false;
  }
  /** Take every quote back. An order can fill while its cancel is on the way, so read again and repeat. */
  async function clear() {
    stopped = true; clearInterval(t); while (busy) await new Promise((r) => setTimeout(r, 200));
    for (let i = 0; i < 5; i++) { const ids = [...(await book.ordersOf(me))]; if (!ids.length) return; await tx(() => book.cancelMany(ids.slice(0, 60))).catch((e) => log('cancel failed: ' + why(e))); }
  }
  const t = setInterval(round, everyMs); await round();
  return { address: me, stop: () => { stopped = true; clearInterval(t); }, round, clear };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { hl } = await import('../server/hl.js'), { BOOK, CHAIN_ID, RPC_URLS } = await import('../server/config.js');
  if (!process.env.QUOTER_KEY || !BOOK) { console.error('set QUOTER_KEY, and BOOK_ADDR when there is no deployments file'); process.exit(1); }
  const provider = new ethers.JsonRpcProvider(RPC_URLS[0], CHAIN_ID, { staticNetwork: true, batchMaxCount: 1, pollingInterval: 1000 });
  const signer = new ethers.NonceManager(new ethers.Wallet(process.env.QUOTER_KEY, provider)), usdcAddr = await new ethers.Contract(BOOK, BOOK_ABI, provider).usdc();
  console.log('quoting as', await signer.getAddress());
  const q = await startQuoter({ signer, bookAddr: BOOK, usdcAddr, hl, markets: +(process.env.QUOTE_MARKETS || 12), size: BigInt(process.env.QUOTE_SIZE || 50), spread: +(process.env.QUOTE_SPREAD || 20), everyMs: +(process.env.QUOTE_MS || 30_000), log: console.log });
  console.log('first round done. Ctrl+C cancels the quotes and stops.');
  process.once('SIGINT', async () => { console.log('cancelling the quotes'); await q.clear(); process.exit(0); });
}
