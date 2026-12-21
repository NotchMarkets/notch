// Publishes the contracts' source on Sourcify, which supports Ink. Ink's Blockscout explorer verifies from Sourcify too.
//   node scripts/verify.mjs [chainId]
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const chainId = process.argv[2] || '57073', file = new URL(`../deployments/${chainId}.json`, import.meta.url);
if (!existsSync(file)) { console.error(`nothing is deployed on chain ${chainId} yet`); process.exit(1); }
const d = JSON.parse(readFileSync(file, 'utf8')), local = path.join(os.homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'forge.exe' : 'forge');
for (const [at, name] of [[d.oracle, 'src/MirrorOracle.sol:MirrorOracle'], [d.book, 'src/OutcomeBook.sol:OutcomeBook'], [d.qfactory, 'src/HashAccount.sol:HashAccountFactory']]) {
  console.log(`\n${name} at ${at}`);
  spawnSync(existsSync(local) ? local : 'forge', ['verify-contract', at, name, '--chain', chainId, '--verifier', 'sourcify'], { cwd: fileURLToPath(new URL('../contracts', import.meta.url)), stdio: 'inherit' });
}
