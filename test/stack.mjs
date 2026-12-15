// Starts the development stack (local chain, contracts, server, keeper, quoter) for a test, and stops all of it again.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = process.env.PORT || '8396', BASE = 'http://localhost:' + PORT;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const get = (p) => fetch(BASE + p).then((r) => r.json());
/** Counts checks and stops at the first that fails. */
export const checks = () => { const ok = (c, m) => { if (!c) throw new Error('FAILED: ' + m); ok.n++; if (process.env.VERBOSE) console.log('ok', ok.n, m); }; ok.n = 0; return ok; };
export const fails = async (fn) => { try { await fn(); return false; } catch { return true; } };

/** Resolves once the quoter has put both sides of a book on a market that stays open for at least another hour. */
export async function startStack(env = {}) {
  const proc = spawn(process.execPath, [path.join(ROOT, '_dev', 'dev.mjs')], { env: { ...process.env, PORT, RATE_PER_MIN: '0', VIEW_MS: '0', QUOTE_MARKETS: '12', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', gone = false; for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => { out = (out + d).slice(-6000); });
  proc.on('exit', () => { gone = true; });
  // on Windows killing a process leaves its children alive, and the local chain is one
  const stop = () => { if (gone) return; gone = true; if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); else proc.kill('SIGTERM'); };
  process.on('exit', stop);
  for (let i = 0; i < 240 && !gone; i++) {
    await sleep(1000);
    try {
      const d = await get('/api/markets'), all = d.groups.flatMap((g) => g.outcomes.map((o) => ({ ...o, expiry: g.expiry })));
      const market = all.find((o) => o.bid && o.ask && o.ask > 100 && o.ask < 900 && o.expiry > Date.now() + 3600e3); if (market) return { market, cfg: await get('/api/config'), stop, output: () => out };
    } catch {}
  }
  stop(); throw new Error('the stack did not come up:\n' + out);
}
