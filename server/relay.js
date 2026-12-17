// The relay carries a quantum-safe account's signed calls onto the chain. It pays gas and nothing else: an account obeys
// only its own one-time keys, so the relay cannot change, reorder or invent a call, and any wallet can carry the same
// signed calls if the relay is down.
import { ethers } from 'ethers';
import { ACCOUNT_ABI, QFACTORY_ABI, ACCOUNT_CODEHASH } from '../client/abi.js';
import { provider, book, Sender, l1Gas, gasPrice, reason } from './chain.js';
import { fixed } from './state.js';
import { keeper } from './keeper.js';
import { allow } from './net.js';
import { CHAIN_ID, BOOK, ORACLE, QFACTORY, num, isAddr, log } from './config.js';

const relayer = QFACTORY && book ? (process.env.RELAYER_KEY ? new Sender(process.env.RELAYER_KEY) : keeper) : null;
// per account, per caller, and for the relay as a whole
const LIMIT = { perMin: num('RELAY_PER_MIN', 10), perDay: num('RELAY_PER_DAY', 400), tries: num('RELAY_TRIES_PER_MIN', 40), creates: num('RELAY_CREATES_PER_DAY', 6), allMin: num('RELAY_ALL_PER_MIN', 90), allDay: num('RELAY_ALL_PER_DAY', 4000), allCreates: num('RELAY_ALL_CREATES_PER_DAY', 300) };
const DAY = 86400e3, CREATE_GAS = 1_900_000n, MOST = 5_400_000n; // the most gas one batch may use for its calls
const factory = QFACTORY ? new ethers.Contract(QFACTORY, QFACTORY_ABI, provider) : null, accountI = new ethers.Interface(ACCOUNT_ABI);
export const relay = { address: '', on: false, carried: 0 };

/** The relay is offered only while it can pay for at least twenty more transactions. */
export async function checkRelay() {
  if (!relayer) return; const was = relay.on;
  try { relay.on = (await provider.getBalance(relayer.address)) > (await gasPrice()) * CREATE_GAS * 20n; } catch { return; }
  relay.address = relay.on ? relayer.address : '';
  if (was !== relay.on) log(relay.on ? `[relay] on, paying gas from ${relayer.address}` : `[relay] off: ${relayer.address} needs HYPE for gas`);
}

export const bad = (m, code = 400) => { throw Object.assign(new Error(m), { http: code }); };
export const isH32 = (h) => typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h);
const needRelay = () => relay.on || bad('the relay is not running on this server; any wallet can carry the same signed calls', 503);
const busy = () => allow('all', LIMIT.allMin, 60e3) || bad('the relay is busy; try again in a minute', 429);

const verified = new Set();
/** The live state of a quantum-safe account. Refuses an address that does not run the account code. */
export async function qAccount(address) {
  if (!verified.has(address)) {
    const code = await provider.getCode(address); if (code === '0x') bad('there is no account at that address');
    if (ethers.keccak256(code) !== ACCOUNT_CODEHASH) bad('that address is not a NOTCH quantum-safe account');
    if (verified.size > 20_000) verified.clear(); verified.add(address);
  }
  const c = new ethers.Contract(address, ACCOUNT_ABI, provider), [next, epoch, height] = (await Promise.all([c.next(), c.epoch(), c.height()])).map(Number);
  return { c, next, epoch, height, size: 2 ** height, left: 2 ** height - next };
}
/** The calls in the exact form they are signed in. Only the book, the oracle, USDC and the account itself can be called. */
export function cleanCalls(account, calls) {
  if (!Array.isArray(calls) || !calls.length || calls.length > 6) bad('send between one and six calls');
  const open = new Set([BOOK, ORACLE, fixed.usdc, account].map((x) => String(x).toLowerCase()));
  return calls.map((c) => {
    if (!isAddr(c?.to) || typeof c.data !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(c.data) || c.data.length > 4098) bad('each call needs a "to" address and hex "data"');
    if (!open.has(c.to.toLowerCase())) bad('the relay only carries calls to the book, the oracle, USDC and the account itself');
    return { to: ethers.getAddress(c.to.toLowerCase()), data: c.data.toLowerCase() };
  });
}
export const qDigest = (account, epoch, index, calls) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['uint256', 'address', 'uint32', 'uint32', 'tuple(address to, bytes data)[]'], [CHAIN_ID, account, epoch, index, calls]));
/** Run the calls as the account without a signature. Throws the reason they would fail; resolves to the gas they need. */
export async function dryRun(account, calls) {
  try { return await provider.estimateGas({ from: account, to: account, data: accountI.encodeFunctionData('run', [calls]) }); } catch (e) { bad('those calls would fail: ' + reason(e)); }
}

const opening = new Map(); // accounts whose transaction is on its way
export async function relayCreate(b, ip) {
  needRelay(); const height = Number(b.height); if (!isH32(b.root) || /^0x0+$/.test(b.root) || !Number.isInteger(height) || height < 3 || height > 16) bad('root must be 32 bytes of hex and height a whole number from 3 to 16');
  const address = await factory.addressOf(b.root, height);
  if ((await provider.getCode(address)) !== '0x') return { address, existed: true };
  if (opening.has(address)) return { ...(await opening.get(address)), again: true };
  if (!allow('c:' + ip, LIMIT.creates, DAY)) bad('that is enough new accounts from one place for today', 429);
  if (!allow('creates', LIMIT.allCreates, DAY)) bad('the relay has opened enough accounts for today; a wallet can open one at any time', 429);
  busy();
  const p = open(address, b.root, height); opening.set(address, p); setTimeout(() => opening.delete(address), 120e3).unref(); p.catch(() => opening.delete(address)); return p;
}
async function open(address, root, height) {
  const data = factory.interface.encodeFunctionData('create', [root, height]), tx = await relayer.send(QFACTORY, data, { gasLimit: CREATE_GAS + (await l1Gas(QFACTORY, data)) * 2n });
  relay.carried++; return { address, hash: tx.hash };
}

// What has been carried: a batch that arrives twice is answered twice and sent once, and a key that has signed one batch
// is not accepted for another. Both are written down only once the signature has been checked, so nobody can fill them
// in for somebody else's account.
const sent = new Map(), signed = new Map();
const trim = (m) => { if (m.size > 5000) for (const k of [...m.keys()].slice(0, 1000)) m.delete(k); };
export async function relayExecute(b, ip) {
  needRelay(); const account = isAddr(b.account) ? ethers.getAddress(b.account.toLowerCase()) : bad('account must be a 0x address'), calls = cleanCalls(account, b.calls), index = Number(b.index);
  if (!Number.isInteger(index) || index < 0) bad('index must be the number of the key that signed');
  if (!Array.isArray(b.sig) || b.sig.length !== 67 || !b.sig.every(isH32)) bad('sig must be the 67 hashes of a one-time signature');
  if (!Array.isArray(b.path) || b.path.length > 20 || !b.path.every(isH32)) bad('path must be the Merkle path of the key');
  if (!allow('t:' + ip, LIMIT.tries, 60e3)) bad('too many requests from one place; try again in a minute', 429);
  const a = await qAccount(account), digest = qDigest(account, a.epoch, index, calls), id = account + ':' + a.epoch + ':' + index, key = id + ':' + digest;
  if (sent.has(key)) return { ...(await sent.get(key)), again: true };
  if (index < a.next) bad(`key ${index} is spent; the next key is ${a.next}`, 409);
  if (signed.has(id) && signed.get(id) !== digest) bad(`key ${index} has already signed another batch; sign this one with a later key`, 409);
  if (index >= a.size) bad('there is no such key in this set');
  const p = carry(a, account, calls, index, b, () => { signed.set(id, digest); trim(signed); });
  sent.set(key, p); trim(sent); p.catch(() => sent.delete(key)); return p;
}
async function carry(a, account, calls, index, b, checked) {
  // A generous gas limit, because unused gas costs nothing and an account refuses a batch that was sent with too little.
  // It covers the signature check, the calls with half as much again on top of what they need now, and the share that
  // pays for posting the data to Ethereum.
  const need = await provider.estimateGas({ from: account, to: account, data: accountI.encodeFunctionData('run', [calls]) }).catch(() => 0n), room = [(need * 3n) / 2n, BigInt(calls.length) * 900_000n].reduce((x, y) => (x > y ? x : y));
  const data = accountI.encodeFunctionData('execute', [calls, index, b.sig, b.path]), gasLimit = 600_000n + BigInt(a.height) * 9000n + (room > MOST ? MOST : room) + (await l1Gas(account, data)) * 2n; let ok;
  try { ok = await a.c.execute.staticCall(calls, index, b.sig, b.path, { from: relayer.address, gasLimit }); } catch (e) { bad('the account refused that signature: ' + (reason(e) || `it does not match key ${index} of set ${a.epoch}`)); }
  checked(); // from here on the request is known to come from the account's owner
  if (!ok) bad('those calls would fail inside the account, so nothing was sent. Sign the next batch with a later key.');
  if (!allow('a:' + account, LIMIT.perMin, 60e3) || !allow('d:' + account, LIMIT.perDay, DAY)) bad('this account is sending faster than the relay carries; try again in a minute', 429);
  if (!allow('carries', LIMIT.allDay, DAY)) bad('the relay has carried enough for today; a wallet can carry the same signed calls', 429);
  busy();
  const tx = await relayer.send(account, data, { gasLimit }); relay.carried++; return { hash: tx.hash, epoch: a.epoch, index };
}
