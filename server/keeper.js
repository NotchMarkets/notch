// The keeper carries Hyperliquid settlements onto the chain and challenges reports that do not match them.
// Its key posts bonds and pays gas; it never holds user funds. Without it the site still works, and anyone can report,
// challenge and finalize on the oracle contract directly. The arbiter key can only act on a challenged report.
import { ethers } from 'ethers';
import { resultOf, knownResult, spare } from './hl.js';
import { provider, oracle, erc20, readMany, follow, Sender, reason } from './chain.js';
import { chain, fixed, readFixed, snapOf, isLive, mirror } from './state.js';
import { ORACLE, START_BLOCK, num, log } from './config.js';

export const keeper = process.env.KEEPER_KEY && oracle ? new Sender(process.env.KEEPER_KEY) : null;
export const arbiter = process.env.ARBITER_KEY && oracle ? new Sender(process.env.ARBITER_KEY) : null;
const GRACE = num('CHALLENGE_GRACE_S', 60); // how long a report on an unsettled outcome may stand before it is challenged
const CHECKS = 25, LOOKUPS = num('KEEPER_LOOKUPS', 12); // questions to Hyperliquid per round: about open reports, and about markets without one
// Outcomes the operator has confirmed Hyperliquid took off its list without ever settling them. They pay one half a side.
const VOID = new Set((process.env.VOID_OUTCOMES || '').split(',').map(Number).filter((n) => n > 0));

export const notes = [];
const note = (m) => { log('[keeper]', m); notes.push({ at: Date.now(), m }); if (notes.length > 100) notes.shift(); };
const said = new Map(); // repeat the same complaint at most every ten minutes
const complain = (key, m) => { if (Date.now() - (said.get(key) || 0) < 600_000) return; if (said.size > 1000) said.clear(); said.set(key, Date.now()); note(m); };
let acted = false;
const act = async (who, fn, args) => { try { await who.call(oracle, fn, args); return (acted = true); } catch (e) { note(`${fn}(${args.join(', ')}) failed: ${reason(e)}`); return false; } };

const truth = async (id) => (VOID.has(id) ? { value: 500_000, details: 'taken off Hyperliquid without a result' } : resultOf(id));

// Reports waiting for an end, followed from the oracle's own events. This covers outcomes nobody has traded yet:
// a wrong result on one of those would close the market before it opened.
const open = new Set(); let oracleLog = null;
async function readOracleLog() {
  const head = await provider.getBlockNumber();
  oracleLog ||= follow(oracle, START_BLOCK || Math.max(0, head - 3_000_000), (ev) => { const id = Number(ev.args.id); if (ev.name === 'Reported' || ev.name === 'Challenged') open.add(id); else if (ev.name === 'Settled' || ev.name === 'Dismissed') open.delete(id); });
  await oracleLog.next(head);
}

let turn = 0;
/** One round. Resolves to true when it changed something, so the next round can follow at once. */
export async function keeperRun() {
  acted = false; if (!keeper && !arbiter) return false;
  await readFixed(); await readOracleLog();
  const now = Number(BigInt((await provider.send('eth_getBlockByNumber', ['latest', false])).timestamp)), bond = BigInt(fixed.bond); // chain time, the clock the oracle uses
  for (const [id, s] of chain.snaps) if (s.status === 1 || s.status === 2) open.add(id);

  let usdc = 0n;
  if (keeper) {
    if ((await oracle.owed(keeper.address)) > 0n && (await act(keeper, 'collect', []))) note('collected returned bonds');
    usdc = await erc20(fixed.usdc).balanceOf(keeper.address);
    if (usdc >= bond && (await erc20(fixed.usdc).allowance(keeper.address, ORACLE)) < usdc) await keeper.call(erc20(fixed.usdc), 'approve', [ORACLE, ethers.MaxUint256]).catch((e) => note('approving bonds failed: ' + reason(e)));
  }
  const afford = (what) => { if (usdc >= bond) return true; complain('funds', `${what}, but the keeper holds ${Number(usdc) / 1e6} USDC and a bond is ${Number(bond) / 1e6}. Fund ${keeper.address}.`); return false; };

  // ---- reports that are open, the oldest first: finalize the right ones, challenge the wrong ones, rule on the challenged ones
  const ids = [...open], reports = await readMany(ids.map((id) => [oracle, 'reports', [id]]));
  const queue = ids.map((id, i) => ({ id, status: Number(reports[i][0]), value: Number(reports[i][1]), at: Number(reports[i][3]), reporter: reports[i][4] })).sort((a, b) => b.status - a.status || a.at - b.at);
  let asked = 0;
  for (const { id, status, value, at, reporter } of queue) {
    if (status === 0 || status === 3) { open.delete(id); continue; }
    if (status === 2 && now >= at + fixed.ruling) { if (await act(keeper || arbiter, 'timeout', [id])) { open.delete(id); note(`outcome ${id} settled at one half: the ruling period ended`); } continue; }
    if (status === 2 && !arbiter) continue;
    if (!knownResult(id) && ++asked > CHECKS) continue; // the rest waits for the next round
    const t = await truth(id); if (t === undefined) continue; // Hyperliquid did not answer: do nothing
    if (status === 2) {
      if (t) { if (await act(arbiter, 'rule', [id, t.value])) { open.delete(id); note(`ruled outcome ${id} = ${t.value / 1e6}`); } }
      else if (await act(arbiter, 'dismiss', [id])) { open.delete(id); note(`dismissed an early report on outcome ${id}`); }
      continue;
    }
    if (t && t.value === value) { if (now >= at + fixed.window && (await act(keeper || arbiter, 'finalize', [id]))) { open.delete(id); note(`finalized outcome ${id} = ${value / 1e6}`); } continue; }
    const says = t ? t.value / 1e6 : 'not settled';
    if (now >= at + fixed.window) { complain('late' + id, `the report on outcome ${id} (${value / 1e6}) was not challenged in time; Hyperliquid says ${says}`); continue; }
    if (!keeper || reporter === keeper.address || (!t && now < at + GRACE)) continue;
    // challenge with Hyperliquid's value, or with any other value when Hyperliquid has not settled it at all
    if (afford(`outcome ${id} has a wrong report`) && (await act(keeper, 'challenge', [id, t ? t.value : value === 500_000 ? 0 : 500_000]))) { usdc -= bond; note(`challenged the report on outcome ${id}: it says ${value / 1e6}, Hyperliquid says ${says}`); }
  }

  // ---- results nobody has reported: only markets that hold money here, the largest first
  if (!keeper || !mirror.at) return acted;
  const due = chain.listed.filter((id) => !isLive(id) && !open.has(id) && snapOf(id).status === 0 && snapOf(id).backing !== '0').sort((a, b) => Number(BigInt(snapOf(b).backing) - BigInt(snapOf(a).backing)));
  // the top half of every round is the largest markets; the other half moves through the rest, so a small one is never starved
  const half = Math.ceil(LOOKUPS / 2), top = due.slice(0, half), tail = due.slice(half), next = Array.from({ length: Math.min(LOOKUPS - half, tail.length) }, (_, i) => tail[(turn + i) % tail.length]);
  turn = tail.length ? (turn + next.length) % tail.length : 0;
  for (const id of [...top, ...next]) {
    if (!knownResult(id) && !spare(20)) break;
    const t = await truth(id); if (!t) continue;
    if (Number((await oracle.reports(id))[0]) !== 0) { open.add(id); continue; }
    // keep one bond free for a challenge, unless one bond is all there is
    if (usdc < 2n * bond && open.size) { complain('reserve', `holding back results: ${Number(usdc) / 1e6} USDC left and one bond is kept for a challenge. Fund ${keeper.address}.`); break; }
    if (!afford(`outcome ${id} is ready to report`)) break;
    if (await act(keeper, 'report', [id, t.value])) { usdc -= bond; open.add(id); note(`reported outcome ${id} = ${t.value / 1e6} (${t.details || 'settled on Hyperliquid'})`); }
  }
  return acted;
}
