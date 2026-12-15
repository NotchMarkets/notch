#!/usr/bin/env node
// NOTCH agent kit: trade NOTCH from a quantum-safe account with no wallet.
// The account is a contract owned by a Merkle root of one-time hash keys. This file makes the keys, signs each
// batch of calls with the next one, and hands the signature to NOTCH's relay over MCP. The relay pays the gas.
//
//   node agent/notch-agent.mjs new                         make an account (keys stay in ./notch-agent.json)
//   node agent/notch-agent.mjs status                      balances, positions, orders, keys left
//   node agent/notch-agent.mjs markets [words]             markets with a book
//   node agent/notch-agent.mjs buy  <market> <yes|no> <price in cents> <shares>
//   node agent/notch-agent.mjs sell <market> <yes|no> <price in cents> <shares>
//   node agent/notch-agent.mjs cancel <order id> [more ids]
//   node agent/notch-agent.mjs redeem <market>
//   node agent/notch-agent.mjs withdraw <usdg>             book balance -> the account
//   node agent/notch-agent.mjs send <usdg> <0x address>    the account -> any address
//   node agent/notch-agent.mjs rotate                      install the next set of keys (done by itself when a set runs out)
//
// NOTCH_URL picks the server (default: the site in project.json), NOTCH_AGENT_FILE the key file.
// As a library: import { Agent } from './notch-agent.mjs'.
//
// The server is not trusted with anything that matters. This file builds every call itself, compares it with what the
// server proposes, computes the message it signs itself, and remembers which keys have signed, so a server that lies
// can refuse service and nothing more.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ethers } from 'ethers';
import { makeQ, nextKey } from '../client/quantum.js';
import { BOOK_ABI, ERC20_ABI, ACCOUNT_ABI } from '../client/abi.js';

const Q = makeQ(ethers), bookI = new ethers.Interface(BOOK_ABI), erc20I = new ethers.Interface(ERC20_ABI), accountI = new ethers.Interface(ACCOUNT_ABI);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), own = (f) => { try { return JSON.parse(readFileSync(new URL('../' + f, import.meta.url), 'utf8')); } catch { return {}; } };
const base = (v) => BigInt(Math.round(Number(v) * 1e6)), same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

export class Agent {
  /** state = { seed, address, height, chainId, contracts, used: { [set]: highest key that has signed }, trees: { [set]: packed tree } } */
  constructor({ url = process.env.NOTCH_URL || own('project.json').site || 'http://localhost:8394', file = process.env.NOTCH_AGENT_FILE || './notch-agent.json', state = null } = {}) {
    this.url = url.replace(/\/$/, ''); this.file = file; this.id = 0;
    this.state = state || (file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
  }
  get address() { return this.state?.address || ''; }
  save() { if (!this.file) return; const tmp = this.file + '.tmp'; writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', { mode: 0o600 }); renameSync(tmp, this.file); }
  /** Call one of NOTCH's MCP tools. */
  async tool(name, args = {}) {
    const r = await fetch(this.url + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json(); if (j.error) throw new Error(j.error.message);
    const text = j.result.content[0].text; if (j.result.isError) throw new Error(text); return JSON.parse(text);
  }
  async tree(set) {
    const s = this.state; s.trees ||= {};
    if (!s.trees[set]) { s.trees[set] = Q.pack(await Q.tree(ethers.getBytes(s.seed), set, s.height)); this.save(); }
    return Q.unpack(s.trees[set]);
  }
  /** The contracts this account trades on: the ones published with this repository, or the ones seen when it was made. */
  get contracts() { const d = own(`deployments/${this.state.chainId}.json`); return d.book && d.usdg ? { book: d.book, usdg: d.usdg } : this.state.contracts; }
  /** Make the keys and the account. Nothing but the Merkle root leaves this machine. */
  async create(height = 8) {
    if (this.state) throw new Error('this key file already holds an account: ' + this.state.address);
    const seed = ethers.hexlify(ethers.randomBytes(32)), levels = await Q.tree(ethers.getBytes(seed), 0, height);
    const out = await this.tool('create_quantum_account', { root: Q.rootOf(levels), height });
    this.state = { seed, address: ethers.getAddress(out.address), height, chainId: out.chainId, contracts: out.contracts, used: {}, trees: { 0: Q.pack(levels) } }; this.save();
    for (let i = 0; i < 60; i++) { try { await this.tool('get_quantum_account', { address: out.address }); break; } catch { await sleep(1000); } }
    return out;
  }
  /** Sign calls ({ to, data }) with the next one-time key and send them through the relay as one batch. */
  async sign(calls, rotating = false) {
    const s = this.state; s.used ||= {}; calls = calls.map((c) => ({ to: ethers.getAddress(c.to), data: c.data.toLowerCase() }));
    const a = await this.tool('get_quantum_account', { address: s.address }), set = Number(a.key_set), used = s.used[set] ?? -1, size = 2 ** s.height;
    if (!rotating && Math.max(Number(a.next_key), used + 1) >= size - 1) { await this.rotate(); return this.sign(calls); } // only the reserved key is left
    await this.tool('get_quantum_account', { address: s.address, transactions: calls }); // runs them as the account; a batch that would fail stops here and costs no key
    const index = nextKey(Number(a.next_key), used, size, rotating), levels = await this.tree(set), message = Q.digest(s.chainId, s.address, set, index, calls);
    s.used[set] = Math.max(used, index); this.save(); // written down before the signature leaves this machine
    const sent = await this.tool('relay_quantum_calls', { account: s.address, index, calls, sig: Q.sign(ethers.getBytes(s.seed), set, index, message), path: Q.path(levels, index) });
    for (let i = 0; i < 80; i++) {
      await sleep(i < 5 ? 500 : 1500); const now = await this.tool('get_quantum_account', { address: s.address, transaction_hash: sent.hash });
      if (now.batch?.mined) { if (!now.batch.ok) throw new Error('the calls failed inside the account: ' + (now.batch.reason || 'no reason given')); return { hash: sent.hash, key: index, key_set: set, keys_left: now.keys_left }; }
    }
    throw new Error('sent as ' + sent.hash + ' but not confirmed yet');
  }
  /** Replace the key set with the next one, derived from the same seed. */
  async rotate() {
    const s = this.state, a = await this.tool('get_quantum_account', { address: s.address }), root = Q.rootOf(await this.tree(Number(a.key_set) + 1));
    return this.sign([{ to: s.address, data: accountI.encodeFunctionData('rotate', [root, s.height]) }], true);
  }
  status() { return Promise.all([this.tool('get_account', { address: this.address }), this.tool('get_quantum_account', { address: this.address })]).then(([a, q]) => ({ ...a, keys_left: q.keys_left, key_set: q.key_set })); }

  /** Take the server's transactions only if they are exactly the calls built here. */
  agree(theirs, mine) {
    if (theirs.length !== mine.length || theirs.some((t, i) => !same(t.to, mine[i].to) || !same(t.data, mine[i].data))) throw new Error('the server proposed something other than what was asked for; nothing was signed');
    return mine;
  }
  async order(action, market, side, price_cents, shares, fill_now_only = false) {
    const b = await this.tool('build_order', { address: this.address, market: +market, side, action, price_cents: +price_cents, shares: +shares, fill_now_only }), { book, usdg } = this.contracts;
    const yes = side === 'yes', sell = action === 'sell', q = Math.round(+price_cents * 10), units = BigInt(Math.round(+shares * 1000)) * 1000n;
    const mine = [{ to: book, data: bookI.encodeFunctionData('place', [+market, yes !== sell, sell, yes ? q : 1000 - q, units, fill_now_only ? 1 : 0, 40]) }];
    if (b.transactions.length === 2) { // an approval comes first: for the book, and never more than the order can cost with a 2% fee, the most the contract allows
      const t = b.transactions[0], [spender, amount] = erc20I.decodeFunctionData('approve', t.data), most = (units * BigInt(q)) / 1000n + (units * BigInt(Math.min(q, 1000 - q)) * 200n) / 10_000_000n;
      if (sell || !same(spender, book) || amount > most) throw new Error('the server asked for an approval this order does not need; nothing was signed');
      mine.unshift({ to: usdg, data: erc20I.encodeFunctionData('approve', [book, amount]) });
    }
    return { ...(await this.sign(this.agree(b.transactions, mine))), summary: b.summary };
  }
  buy(market, side, price_cents, shares, now) { return this.order('buy', market, side, price_cents, shares, now); }
  sell(market, side, price_cents, shares, now) { return this.order('sell', market, side, price_cents, shares, now); }
  cancel(ids) { ids = [...new Set(ids.map(Number))]; return this.sign([{ to: this.contracts.book, data: bookI.encodeFunctionData(ids.length === 1 ? 'cancel' : 'cancelMany', [ids.length === 1 ? ids[0] : ids]) }]); }
  redeem(market) { return this.sign([{ to: this.contracts.book, data: bookI.encodeFunctionData('redeem', [+market]) }]); }
  withdraw(usdg) { return this.sign([{ to: this.contracts.book, data: bookI.encodeFunctionData('withdraw', [base(usdg)]) }]); }
  /** Move USDG out of the account to any address. */
  send(usdg, to) { return this.sign([{ to: this.contracts.usdg, data: erc20I.encodeFunctionData('transfer', [ethers.getAddress(to), base(usdg)]) }]); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [cmd, ...a] = process.argv.slice(2), ag = new Agent(), need = () => { if (!ag.state) { console.error('No account yet. Run: node agent/notch-agent.mjs new'); process.exit(1); } };
  const show = (v) => console.log(JSON.stringify(v, null, 2));
  try {
    if (cmd === 'new') { const r = await ag.create(); console.log(`Account ${r.address}\nKeys saved to ${ag.file}. Keep that file: it is the account.\nFund it by sending USDG on Robinhood Chain to the address above.`); }
    else if (cmd === 'markets') show(await ag.tool('search_markets', { query: a.join(' '), has_book: true, limit: 20 }));
    else if (cmd === 'status') { need(); show(await ag.status()); }
    else if (cmd === 'buy' || cmd === 'sell') { need(); show(await ag.order(cmd, a[0], a[1], a[2], a[3])); }
    else if (cmd === 'cancel') { need(); show(await ag.cancel(a)); }
    else if (cmd === 'redeem') { need(); show(await ag.redeem(a[0])); }
    else if (cmd === 'withdraw') { need(); show(await ag.withdraw(a[0])); }
    else if (cmd === 'send') { need(); show(await ag.send(a[0], a[1])); }
    else if (cmd === 'rotate') { need(); show(await ag.rotate()); }
    else console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 18).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  } catch (e) { console.error(e.message); process.exit(1); }
}
