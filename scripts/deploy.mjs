// Deploys MirrorOracle, OutcomeBook and HashAccountFactory to Ink.
//   node scripts/deploy.mjs --keys=<file>          dry run: checks everything, prints addresses and cost, sends nothing
//   node scripts/deploy.mjs --keys=<file> --yes    deploys and writes deployments/<chainId>.json
// The key file holds lines like DEPLOYER_KEY=0x…, SINK=0x…, ARBITER=0x…; the same names work as environment variables.
// SINK receives taker fees and ARBITER rules on challenged results. Both are fixed for good once deployed.
// Optional: USDC (default: Circle's USDC on Ink), RPC_URL, BOND (USDC, default 10), WINDOW (s, default 7200),
// RULING (s, default 259200), FEE_BPS (default 100). A run that stops halfway continues where it stopped.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ethers } from 'ethers';
import { deployOne, initCode, DEFAULTS, USDC, RPC, U } from './lib.mjs';

const die = (m) => { console.error(m); process.exit(1); };
const yes = process.argv.includes('--yes'), force = process.argv.includes('--force'), kf = (process.argv.find((a) => a.startsWith('--keys=')) || '').slice(7);
const file = {}; if (kf) { if (!existsSync(kf)) die('no such key file: ' + kf); for (const l of readFileSync(kf, 'utf8').split(/\r?\n/)) { const m = /^\s*([A-Z_]+)\s*=\s*(\S+)\s*$/.exec(l); if (m) file[m[1]] = m[2]; } }
const val = (k) => process.env[k] || file[k] || '', need = (k) => val(k) || die(`set ${k}, or name a key file with --keys=`);
const provider = new ethers.JsonRpcProvider(val('RPC_URL') || RPC, undefined, { batchMaxCount: 1 }), chainId = Number((await provider.getNetwork()).chainId);
const wallet = new ethers.Wallet(need('DEPLOYER_KEY'), provider), me = wallet.address, sink = ethers.getAddress(need('SINK')), arbiter = ethers.getAddress(need('ARBITER'));
const usdc = ethers.getAddress(val('USDC') || (chainId === 57073 ? USDC : need('USDC')));
const p = { bond: BigInt(val('BOND') || Number(DEFAULTS.bond / U)) * U, window: +(val('WINDOW') || DEFAULTS.window), ruling: +(val('RULING') || DEFAULTS.ruling), feeBps: +(val('FEE_BPS') || DEFAULTS.feeBps) };

const out = new URL(`../deployments/${chainId}.json`, import.meta.url); let d = existsSync(out) && !force ? JSON.parse(readFileSync(out, 'utf8')) : {};
if (d.oracle && d.book && d.qfactory) die(`deployments/${chainId}.json already lists every contract. Pass --force to deploy a second copy.`);
if (d.oracle && (d.arbiter !== arbiter || d.sink !== sink)) die('the oracle deployed earlier names a different SINK or ARBITER. Use the same ones, or --force to start again.');

const token = new ethers.Contract(usdc, ['function decimals() view returns (uint8)', 'function symbol() view returns (string)'], provider);
if (Number(await token.decimals()) !== 6) die('the collateral token must have 6 decimals');
if (arbiter === me || sink === me) console.log('note: the deployer is also the ' + (arbiter === me ? 'arbiter' : 'fee address'));
const bal = await provider.getBalance(me), fee = await provider.getFeeData(), price = fee.gasPrice, nonce = await provider.getTransactionCount(me);
console.log(`chain ${chainId} · deployer ${me} · ${ethers.formatEther(bal)} ETH · nonce ${nonce}\ncollateral ${await token.symbol()} ${usdc}\nfee address ${sink}\narbiter ${arbiter}\nbond ${Number(p.bond) / 1e6} USDC · window ${p.window} s · ruling ${p.ruling} s · taker fee ${p.feeBps / 100}% of min(p, 1 - p)\n`);
const steps = [['oracle', 'MirrorOracle', () => [usdc, p.bond, p.window, p.ruling, arbiter, sink]], ['book', 'OutcomeBook', () => [usdc, d.oracle || ethers.getCreateAddress({ from: me, nonce }), sink, p.feeBps]], ['qfactory', 'HashAccountFactory', () => []]].filter(([k]) => !d[k]);
// OP Stack chains such as Ink also charge for posting each transaction to Ethereum, from the balance and outside the gas
const GPO = '0x420000000000000000000000000000000000000F', hasGpo = (await provider.getCode(GPO)) !== '0x', gpo = new ethers.Interface(['function getL1FeeUpperBound(uint256) view returns (uint256)']);
const l1Of = async (data) => (hasGpo ? BigInt(await provider.call({ to: GPO, data: gpo.encodeFunctionData('getL1FeeUpperBound', [ethers.dataLength(data) + 100]) })) : 0n);
let gas = 0n, l1 = 0n, i = 0; for (const [, n, args] of steps) { const data = initCode(n, args()), g = await provider.estimateGas({ from: me, data }), f = await l1Of(data); gas += g; l1 += f; console.log(`${n.padEnd(20)} would be ${ethers.getCreateAddress({ from: me, nonce: nonce + i++ })} · ${g.toLocaleString('en-US')} gas · ${ethers.formatEther(g * price + f)} ETH`); }
const cost = gas * price + l1;
console.log(`${'together'.padEnd(20)} ${gas.toLocaleString('en-US')} gas at ${ethers.formatUnits(price, 'gwei')} gwei${l1 ? ` + ${ethers.formatEther(l1)} ETH to post the data to Ethereum` : ''} · ${ethers.formatEther(cost)} ETH. Have ${ethers.formatEther(cost * 3n)} ETH on the deployer to be safe.`);
if (!yes) { console.log('\nDry run. Nothing was sent. Add --yes to deploy.'); process.exit(0); }
if (bal < (cost * 12n) / 10n) die('\nThe deployer does not hold enough ETH. Nothing was sent.');

const save = () => writeFileSync(out, JSON.stringify(d, null, 2) + '\n'), signer = new ethers.NonceManager(wallet);
for (const [k, n, args] of steps) { const r = await deployOne(signer, n, args(), console.log); d = { usdc, ...d, [k]: r.at, arbiter, sink, bond: p.bond.toString(), window: p.window, ruling: p.ruling, feeBps: p.feeBps, block: d.block || r.block }; save(); }

// read everything back from the chain before calling it done
const O = new ethers.Contract(d.oracle, ['function token() view returns (address)', 'function bond() view returns (uint256)', 'function window() view returns (uint256)', 'function ruling() view returns (uint256)', 'function arbiter() view returns (address)', 'function sink() view returns (address)'], provider);
const B = new ethers.Contract(d.book, ['function usdc() view returns (address)', 'function oracle() view returns (address)', 'function sink() view returns (address)', 'function feeBps() view returns (uint16)'], provider);
const checks = [[await O.token(), usdc], [await O.bond(), p.bond], [await O.window(), BigInt(p.window)], [await O.ruling(), BigInt(p.ruling)], [await O.arbiter(), arbiter], [await O.sink(), sink], [await B.usdc(), usdc], [await B.oracle(), d.oracle], [await B.sink(), sink], [await B.feeBps(), BigInt(p.feeBps)]];
if (checks.some(([a, b]) => a !== b)) die('the contracts do not hold the values they were given: ' + JSON.stringify(checks.map(([a, b]) => [String(a), String(b)])));
console.log(`\nEvery setting reads back as given. Written to deployments/${chainId}.json.\nNext: commit that file, run "npm run verify" to publish the source, and restart the server.`);
