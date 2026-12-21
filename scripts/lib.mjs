// Shared by the deploy script, the dev runner and the tests.
import { readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { ethers } from 'ethers';

export const U = 1_000_000n; // one USDC, and one share
/** Deployment defaults: 10 USDC bond, 2 hour challenge window, 3 days for the arbiter, 1% taker fee on min(p, 1 - p). */
export const DEFAULTS = { bond: 10n * U, window: 7200, ruling: 259200, feeBps: 100 };
/** Circle's USDC on Ink, issued there natively (not bridged), and Ink's public RPC by Gelato. */
export const USDC = '0x2D270e6886d130D724215A266106e6832161EAEd', RPC = 'https://rpc-gel.inkonchain.com';

const FILE = { HashAccountFactory: 'HashAccount' };
export const artifact = (n) => {
  const p = new URL(`../contracts/out/${FILE[n] || n}.sol/${n}.json`, import.meta.url);
  if (!existsSync(p)) throw new Error(`contracts are not built: run "npm run build" first (${n})`);
  return JSON.parse(readFileSync(p, 'utf8'));
};
/** The transaction data that deploys contract `n`. */
export const initCode = (n, args = []) => { const a = artifact(n); return ethers.concat([a.bytecode.object, new ethers.Interface(a.abi).encodeDeploy(args)]); };
export async function deployOne(signer, n, args = [], log = () => {}) {
  const a = artifact(n), c = await new ethers.ContractFactory(a.abi, a.bytecode.object, signer).deploy(...args), rc = await c.deploymentTransaction().wait();
  const at = await c.getAddress(); log(`${n} deployed at ${at}`); return { at, block: rc.blockNumber };
}

/** Deploys MirrorOracle, OutcomeBook and HashAccountFactory. Pass `usdc: null` to deploy a stand-in token on a local chain. */
export async function deployAll(signer, { usdc, arbiter, sink, bond = DEFAULTS.bond, window = DEFAULTS.window, ruling = DEFAULTS.ruling, feeBps = DEFAULTS.feeBps, log = () => {} }) {
  if (!usdc) usdc = (await deployOne(signer, 'MockUSDC', [], log)).at;
  const oracle = await deployOne(signer, 'MirrorOracle', [usdc, bond, window, ruling, arbiter, sink], log);
  const book = await deployOne(signer, 'OutcomeBook', [usdc, oracle.at, sink, feeBps], log);
  const qfactory = await deployOne(signer, 'HashAccountFactory', [], log);
  return { usdc, oracle: oracle.at, book: book.at, qfactory: qfactory.at, arbiter, sink, bond: bond.toString(), window, ruling, feeBps, block: oracle.block };
}

/** Starts a local anvil chain and resolves once it answers. `fork` starts it from a copy of a live chain. */
export async function startAnvil(port, chainId = 31337, fork = '') {
  // Foundry installs to ~/.foundry/bin, which is not always on PATH for GUI-launched processes.
  const local = path.join(os.homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'anvil.exe' : 'anvil');
  const proc = spawn(existsSync(local) ? local : 'anvil', ['--port', String(port), '--chain-id', String(chainId), '--silent', ...(fork ? ['--fork-url', fork] : [])], { stdio: 'ignore' });
  let gone = false; proc.on('error', () => { gone = true; }); proc.on('exit', () => { gone = true; });
  const url = `http://127.0.0.1:${port}`, stop = () => { try { proc.kill(); } catch {} };
  for (let i = 0; i < 200 && !gone; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' });
      if (Number((await r.json()).result) === chainId) return { proc, url, stop };
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  stop(); throw new Error(`anvil did not start on port ${port}: is Foundry installed, and is the port free?`);
}
