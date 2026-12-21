// What every page shares: the bar, the footer, the wallet, toasts and formatting.
import { BOOK_ABI, ERC20_ABI, ORACLE_ABI } from '/abi.js';
import { stored as qStored, exec as qExec } from '/qaccount.js';
export const NAME = 'NOTCH', TICKER = '$NOTCH';
export const $ = (id) => document.getElementById(id), api = (p) => fetch(p).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || 'request failed'); return j; });
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const usd = (v, dp = 2) => (Number(v) / 1e6).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
export const big = (v) => { const n = Number(v) / 1e6; return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(1) + 'K' : n.toLocaleString('en-US', { maximumFractionDigits: n < 100 ? 2 : 0 }); };
export const sh = (v) => (Number(v) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 3 });
/** base units -> the shortest exact decimal, for filling an input */
export const exact = (v) => { const t = BigInt(v).toString().padStart(7, '0'); return (t.slice(0, -6) + '.' + t.slice(-6)).replace(/\.?0+$/, ''); };
/** What someone typed, as a plain decimal string: "1,000.50" is a thousand, "0,5" is a half, anything else is refused. */
const plain = (v) => { let t = String(v).replace(/\s/g, ''); if (/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(t)) t = t.replaceAll(',', ''); else if (/^\d*,\d+$/.test(t)) t = t.replace(',', '.'); return /^(\d+\.?\d*|\.\d+)$/.test(t) ? t : ''; };
export const typed = (v) => { const t = plain(v); return t ? Number(t) : NaN; };
/** typed dollars or shares -> base units, cut after `dp` decimals */
export const units = (v, dp = 6) => { const [w, f = ''] = plain(v).split('.'); return BigInt(w || 0) * 1000000n + BigInt(f.slice(0, dp).padEnd(6, '0')); };
/** Write HTML only when it changed, so that what is being hovered survives a refresh. Prices move all the time, so a
 *  redraw also waits while a link or button is being pressed, and gives the keyboard its place back. */
let pressed = 0; const spot = (x) => [x.tagName, x.id, [...x.classList].find((c) => c !== 'on' && c !== 'go'), x.getAttribute('href'), JSON.stringify(x.dataset)].join(' ');
addEventListener('pointerdown', (e) => (pressed = e.target.closest?.('a,button') ? Date.now() : 0), true); for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => (pressed = 0), true);
export const put = (el, html) => {
  if (el._html === html || (el._html !== undefined && Date.now() - pressed < 1500)) return false;
  const on = document.activeElement, was = on && on !== el && el.contains(on) ? spot(on) : ''; el._html = html; el.innerHTML = html;
  if (was) [...el.querySelectorAll('a,button')].find((x) => spot(x) === was)?.focus({ preventScroll: true }); return true;
};
/** book price in thousandths -> "58.7¢" */
export const cents = (t) => (t ? (t / 10).toFixed(1) + '¢' : '–');
/** Hyperliquid mid (0..1) -> "58.7¢" */
export const hlc = (m) => (m === null || m === undefined ? '–' : (m * 100).toFixed(1) + '¢');
export const short = (h, n = 6) => (h ? h.slice(0, n) + '…' + h.slice(-4) : '');
export function until(ms) { if (!ms) return ''; const d = ms - Date.now(), a = Math.abs(d), s = a < 3600e3 ? Math.max(1, Math.round(a / 60e3)) + 'm' : a < 48 * 3600e3 ? Math.round(a / 3600e3) + 'h' : Math.round(a / 86400e3) + 'd'; return d >= 0 ? 'in ' + s : s + ' ago'; }
export const when = (ms) => (ms ? new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hour12: false }) + ' UTC' : '');
/** 7200 -> "2 hours" */
export const span = (s) => (s % 86400 === 0 ? s / 86400 + (s === 86400 ? ' day' : ' days') : s % 3600 === 0 ? s / 3600 + (s === 3600 ? ' hour' : ' hours') : Math.round(s / 60) + ' minutes');
/** A dollar split at a price (0..1): what one side pays on the left, what the other pays on the right. */
export const tally = (p) => (p === null || p === undefined ? '<i class="tally none"></i>' : `<i class="tally" style="--p:${(Math.min(1, Math.max(0, p)) * 100).toFixed(1)}"></i>`);

let stack = null;
export function toast(m, err, stay) { if (!stack) { stack = document.createElement('div'); stack.className = 'toasts'; stack.setAttribute('role', 'status'); document.body.appendChild(stack); } (document.querySelector('dialog[open]') || document.body).appendChild(stack); const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = m; stack.appendChild(t); if (!stay) setTimeout(() => t.remove(), err ? 7500 : 4200); return t; }
export const copy = (v, what) => navigator.clipboard.writeText(v).then(() => toast((what || 'Copied') + (what ? ' copied' : '')), () => toast('The browser did not allow copying. Select the text instead.', true));

// The mark: a dollar cut in two, with one notch through both halves at the price they agreed on.
export const MARK = (s = 24, mono) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" aria-hidden="true"><path fill="${mono || 'var(--g)'}" d="M1.5 1.5h21v9.6h-6.6V5.7h-3.4v5.4h-11z"/><path fill="${mono || '#f7f5fa'}" d="M1.5 22.5h21v-9.6h-6.6v5.4h-3.4v-5.4h-11z"/></svg>`;
export const LANDING = [['/markets', 'Markets'], ['/#how', 'How it works'], ['/#settle', 'Settlement'], ['/#contracts', 'Contracts'], ['/#faq', 'FAQ'], ['/docs', 'Docs']];
export const APP = [['/markets', 'Markets'], ['/edge', 'Edge'], ['/portfolio', 'Portfolio'], ['/agents', 'Agents'], ['/quantum', 'Quantum'], ['/docs', 'Docs']];
export const GH_ICO = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.6-1.4-1.4-1.8-1.4-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.9 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.7 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5Z"/></svg>';
export const X_ICO = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.9 1.2h3.7l-8 9.2 9.4 12.4h-7.4l-5.8-7.6-6.6 7.6H.5l8.6-9.8L.1 1.2h7.6l5.2 6.9 6-6.9Zm-1.3 19.4h2L6.5 3.3H4.3l13.3 17.3Z"/></svg>';
let cfgP; export const config = () => (cfgP ||= api('/api/config').catch(() => { cfgP = null; return {}; }));

/** Builds the bar and the footer. With `app: true` the right-hand button is the wallet. */
export function chrome(links = APP, cta = ['/markets', 'Open markets'], { app = false } = {}) {
  const h = document.createElement('header'); h.className = 'nav';
  h.innerHTML = `<a class="logo" href="/" aria-label="${NAME}, home">${MARK(27)}<span>${NAME}</span></a><nav id="menu">${links.map(([u, t]) => `<a href="${u}" ${location.pathname === u ? 'class="on" aria-current="page"' : ''}>${t}</a>`).join('')}</nav><span class="soclinks"></span>${app ? '<button class="pbtn" id="wbtn"><span class="wl">Connect</span></button>' : `<a class="pbtn solid" href="${cta[0]}">${cta[1]}</a>`}<button class="pbtn burger" aria-controls="menu" aria-expanded="false">Menu</button>`;
  document.body.prepend(h); const burger = h.querySelector('.burger'), flip = (on) => { const o = h.classList.toggle('open', on); burger.setAttribute('aria-expanded', o); burger.textContent = o ? 'Close' : 'Menu'; };
  burger.onclick = () => flip(); h.querySelectorAll('nav a').forEach((a) => a.addEventListener('click', () => flip(false))); addEventListener('keydown', (e) => e.key === 'Escape' && flip(false));
  const f = document.createElement('footer'); f.className = 'foot';
  f.innerHTML = `<div class="in"><p class="fine">${NAME} is an order book, an oracle and an account factory on Ink, and none of them has an owner. Market names, reference prices and results are read from Hyperliquid's public API. ${NAME} is an independent project: Hyperliquid, Ink and Kraken do not run it or endorse it. Open source, MIT licence.</p>
    <div class="cols"><div><a href="/markets">Markets</a><a href="/edge">Edge</a><a href="/portfolio">Portfolio</a><a href="/agents">Agents</a><a href="/quantum">Quantum accounts</a></div><div><a href="/#how">How it works</a><a href="/#settle">Settlement</a><a href="/#contracts">Contracts</a><a href="/#roadmap">Roadmap</a><a href="/#faq">FAQ</a></div><div><a href="/docs">Docs</a><a href="/docs#api">API</a><a href="/docs#risks">Risks</a><span class="extl"></span></div></div></div><div class="slab" aria-hidden="true"><span>${NAME}</span><span>${NAME}</span></div>`;
  document.body.appendChild(f);
  const slab = f.querySelector('.slab'); let due = false; const meet = () => { due = false; const r = slab.getBoundingClientRect(); slab.style.setProperty('--s', (1 - Math.min(1, Math.max(0, (innerHeight - r.top) / Math.max(1, r.height)))).toFixed(3)); };
  if (!matchMedia('(prefers-reduced-motion:reduce)').matches) { const q = () => { if (!due) { due = true; requestAnimationFrame(meet); } }; addEventListener('scroll', q, { passive: true }); addEventListener('resize', q); meet(); }
  config().then((c) => { const ext = (u, t) => `<a href="${esc(u)}" target="_blank" rel="noopener">${t}</a>`; let a = '', b = '';
    if (c.gh) { a += `<a class="xbtn" href="${esc(c.gh)}" target="_blank" rel="noopener" aria-label="Source on GitHub">${GH_ICO}</a>`; b += ext(c.gh, 'GitHub'); }
    if (c.x) { a += `<a class="xbtn" href="${esc(c.x)}" target="_blank" rel="noopener" aria-label="${NAME} on X">${X_ICO}</a>`; b += ext(c.x, 'X'); }
    if (c.book && c.explorer) b += ext(`${c.explorer}/address/${c.book}`, 'Book on chain') + ext(`${c.explorer}/address/${c.oracle}`, 'Oracle on chain');
    h.querySelector('.soclinks').innerHTML = a; if (a) h.querySelector('nav').insertAdjacentHTML('beforeend', `<span class="navsoc">${a}</span>`); f.querySelector('.extl').innerHTML = b; });
  if (app) { $('wbtn').onclick = () => (wallet.account ? (location.pathname === '/portfolio' ? wallet.disconnect() : (location.href = '/portfolio')) : connect()); wallet.onChange(paintWallet); wallet.restore(); }
  return h;
}
function paintWallet() { const b = $('wbtn'); if (!b) return; const here = location.pathname === '/portfolio'; b.replaceChildren(Object.assign(document.createElement('span'), { className: 'wl', textContent: wallet.account ? (here ? 'Disconnect' : (wallet.quantum ? 'Q ' : '') + short(wallet.account, 5)) : 'Connect' })); b.title = wallet.account ? (here ? wallet.account : 'Open your portfolio') : ''; }
/** The $NOTCH address, or the plain fact that there is none yet. */
export function caBar(el, token) { if (!el) return; el.innerHTML = `<b>${TICKER}</b><code>${token || 'not launched yet'}</code>`; el.style.cursor = token ? '' : 'default'; el.title = token ? `Copy the ${TICKER} contract address on Ink` : ''; el.onclick = () => token && copy(token, TICKER + ' address'); }

// ------------------------------------------------------------------ wallet
const E = () => window.ethers, subs = [], found = new Map();
// Wallets introduce themselves (EIP-6963), so two installed at once can both be offered.
addEventListener('eip6963:announceProvider', (e) => { const d = e.detail; if (d?.info?.rdns && d.provider) found.set(d.info.rdns, d); }); dispatchEvent(new Event('eip6963:requestProvider'));
const injected = (how) => found.get(String(how).replace(/^eip:/, ''))?.provider || window.ethereum || null;
const phone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/** Ask which wallet to use. Resolves to a name connect() understands; rejects quietly when the dialog is closed. */
function choose(cfg, qa, free) {
  const list = [...found.values()].map((d) => ({ how: 'eip:' + d.info.rdns, icon: /^data:image\//.test(d.info.icon || '') ? d.info.icon : '', name: d.info.name || 'Wallet', note: '' }));
  if (!list.length && window.ethereum) list.push({ how: 'injected', name: 'Browser wallet', note: '' });
  if (free) list.push({ how: 'quantum', mark: true, name: 'Quantum-safe account', note: short(qa.address) + ', no gas to pay' });
  if (cfg.devKey) list.push({ how: 'dev', mark: true, name: 'Local test wallet', note: 'only on this machine' });
  if (list.length === 1 && list[0].how !== 'quantum') return Promise.resolve(list[0].how);
  const links = []; if (!found.size && !window.ethereum) links.push(phone() ? [`https://metamask.app.link/dapp/${location.host}${location.pathname}${location.search}`, 'Open this page in MetaMask'] : ['https://metamask.io/download', 'Install MetaMask']);
  if (cfg.relay && cfg.qfactory && !qa) links.push(['/quantum', 'Trade without a wallet']);
  return new Promise((res, rej) => {
    const d = document.createElement('dialog'); d.className = 'pick';
    d.innerHTML = `<h3>Connect</h3><p>${list.length ? 'NOTCH never holds your keys. Every order is a transaction you sign.' : 'No wallet was found in this browser.'}</p>${list.map((w, i) => `<button data-i="${i}">${w.icon ? `<img src="${esc(w.icon)}" width="30" height="30" alt="">` : `<span>${MARK(26)}</span>`}<b>${esc(w.name)}</b><small>${esc(w.note)}</small></button>`).join('')}${links.map(([u, t]) => `<a href="${esc(u)}" ${/^https/.test(u) ? 'rel="noopener"' : ''}><span>→</span><b>${t}</b></a>`).join('')}<button class="shut" value="x">Close</button>`;
    document.body.appendChild(d); let picked = ''; d.querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => { picked = list[+b.dataset.i].how; d.close(); })); d.querySelector('.shut').onclick = () => d.close(); d.onclick = (e) => e.target === d && d.close();
    d.addEventListener('close', () => { if (stack) document.body.appendChild(stack); d.remove(); picked ? res(picked) : rej(Object.assign(new Error('closed'), { quiet: true })); }); d.showModal();
  });
}

let last = 0; // when a transaction of ours was last mined: until the server has caught up, ask it to read the chain again
export const wallet = {
  account: '', signer: null, book: null, usdc: null, oracle: null, batch: null, dev: false, eoa: '', courier: null, quantum: false, walletless: false,
  onChange(fn) { subs.push(fn); },
  async restore() {
    const how = localStorage.getItem('notch_wallet'); if (!how) return; if (how === 'quantum' && !qStored((await config()).chainId)) return localStorage.removeItem('notch_wallet');
    if (how.startsWith('eip:')) for (let i = 0; i < 8 && !found.has(how.slice(4)); i++) await new Promise((r) => setTimeout(r, 80)); // extensions can be slower than the page
    try { await this.connect(how, true); } catch {}
  },
  async connect(how, quiet) {
    const cfg = await config(); if (!cfg.chainId) throw new Error('The site did not answer. Try again in a moment.'); if (!cfg.book) throw new Error('Trading opens when the contracts are on Ink.');
    if (!E()) throw new Error('The wallet library did not load. Reload the page.');
    const qa = qStored(cfg.chainId), free = !!(qa && cfg.relay && cfg.qfactory); let reader = null;
    how ||= await choose(cfg, qa, free);
    // no wallet at all: the quantum-safe account signs, NOTCH's relay carries the transaction
    if (how === 'quantum') { if (!free) { if (quiet) return; throw new Error('Open a quantum-safe account first.'); } reader = new (E().JsonRpcProvider)(cfg.rpcUrl, cfg.chainId, { staticNetwork: true, batchMaxCount: 1 }); this.signer = null; this.dev = false; }
    else if (how === 'dev') { if (!cfg.devKey) return localStorage.removeItem('notch_wallet'); this.signer = new (E().NonceManager)(new (E().Wallet)(cfg.devKey, new (E().JsonRpcProvider)(cfg.rpcUrl, cfg.chainId, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 400 }))); this.dev = true; }
    else {
      const p = injected(how); if (!p) { if (quiet) return; throw new Error('That wallet is not in this browser any more.'); }
      if (quiet) { if (!(await p.request({ method: 'eth_accounts' })).length) return; } else await p.request({ method: 'eth_requestAccounts' });
      const on = async () => BigInt(await p.request({ method: 'eth_chainId' })) === BigInt(cfg.chainId);
      if (!(await on())) {
        if (quiet) return; const add = () => p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: cfg.chainHex, chainName: cfg.network, nativeCurrency: { name: cfg.gas === 'ETH' ? 'Ether' : cfg.gas, symbol: cfg.gas, decimals: 18 }, rpcUrls: [cfg.rpcUrl], blockExplorerUrls: cfg.explorer ? [cfg.explorer] : [] }] });
        try { await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: cfg.chainHex }] }); } catch (e) { const code = e?.code ?? e?.data?.originalError?.code; if (code === 4001) throw e; await add(); if (!(await on())) await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: cfg.chainHex }] }); }
        if (!(await on())) throw new Error(`Switch your wallet to ${cfg.network} and connect again.`);
      }
      this.signer = await new (E().BrowserProvider)(p).getSigner(); this.dev = false;
      if (!this._hooked) { this._hooked = true; p.on?.('accountsChanged', () => location.reload()); p.on?.('chainChanged', () => location.reload()); }
    }
    this.walletless = how === 'quantum'; this.quantum = false; this.batch = null;
    if (this.walletless) { this.eoa = ''; this.courier = null; }
    else { this.account = await this.signer.getAddress();
      this.book = new (E().Contract)(cfg.book, BOOK_ABI, this.signer); this.usdc = new (E().Contract)(cfg.usdc, ERC20_ABI, this.signer); this.oracle = new (E().Contract)(cfg.oracle, ORACLE_ABI, this.signer);
      this.eoa = this.account; this.courier = this.signer; }
    // trading from a quantum-safe account: every call is signed by a one-time hash key and carried by the wallet above, or by the relay
    if (qa && (qa.on || this.walletless) && cfg.qfactory) {
      const ctx = { courier: this.courier, provider: reader || this.courier.provider, chainId: cfg.chainId, address: qa.address, seed: qa.seed };
      const via = (addr, abi) => { const I = new (E().Interface)(abi); return new Proxy({ target: addr, interface: I }, { get: (t, p) => (p in t ? t[p] : typeof p !== 'string' || p === 'then' ? undefined : (...a) => qExec(ctx, [{ to: addr, data: I.encodeFunctionData(p, a) }])) }); };
      this.account = qa.address; this.quantum = true; this.batch = (calls) => qExec(ctx, calls); this.book = via(cfg.book, BOOK_ABI); this.usdc = via(cfg.usdc, ERC20_ABI); this.oracle = via(cfg.oracle, ORACLE_ABI);
      this.signer = { provider: ctx.provider, getAddress: async () => qa.address, reset: () => ctx.courier?.reset?.(), sendTransaction: (t) => qExec(ctx, [{ to: t.to, data: t.data }]) };
    }
    localStorage.setItem('notch_wallet', how); subs.forEach((f) => f());
  },
  disconnect() { localStorage.removeItem('notch_wallet'); this.account = this.eoa = ''; this.quantum = this.walletless = false; this.signer = this.courier = this.book = this.usdc = this.oracle = this.batch = null; subs.forEach((f) => f()); },
  fresh: () => (Date.now() - last < 8000 ? '?fresh=1' : ''),
  account$() { return this.account ? api('/api/account/' + this.account + this.fresh()) : Promise.resolve(null); },
};
/** Connect, and say why when it does not work. */
export const connect = (how) => wallet.connect(how).catch((e) => { if (!e.quiet) toast(why(e), true); });

const REASONS = {
  settling: 'This market is settling: a result has been reported, so trading is closed.', 'would trade': 'A post-only order cannot trade on entry. Move the price away from the other side.', amount: 'The amount is not valid. The minimum is 1 share, in steps of 0.001.', price: 'The price must be between 0.1¢ and 99.9¢.', 'transfer failed': 'The USDC transfer failed. Check your balance and allowance.', 'bad transfer': 'The USDC transfer failed. Check your balance and allowance.',
  'not your order': 'That order belongs to another address, or it has already been filled.', 'not final': 'This market has no final result yet.', 'no shares': 'You hold no shares in this market.', 'nothing owed': 'There is nothing to collect.',
  'already reported': 'Somebody has already reported a result for this market.', 'nothing to challenge': 'There is no open report to challenge.', 'window closed': 'The challenge window has closed.', 'window open': 'The challenge window is still open.', 'same value': 'A challenge needs a different value.', 'not challenged': 'This report has not been challenged.', 'ruling period open': 'The arbiter still has time to rule.', 'key spent': 'That one-time key has already been used.', 'last key rotates': 'The last key of a set can only install the next set.',
};
/** A readable reason for a failed transaction. */
export function why(e) {
  const r = e?.reason || e?.revert?.args?.[0] || e?.info?.error?.data?.message || '';
  if (REASONS[r]) return REASONS[r];
  if (e?.code === 'ACTION_REJECTED' || e?.code === 4001) return 'You turned the request down in your wallet.';
  if (e?.code === -32002) return 'Your wallet already has a request open. Look at it first.';
  if (e?.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(e?.message || '')) return 'Not enough ETH on Ink to pay for gas.';
  if (/Panic|0x11|underflow/i.test(e?.shortMessage || e?.message || '')) return 'Not enough balance for that.';
  return e?.shortMessage || e?.message || 'Something went wrong.';
}
/** Run a transaction with progress toasts. Returns the receipt, or null if it failed. */
export async function send(label, fn) {
  const t = toast(label + (wallet.quantum ? ': signing with a one-time key' : wallet.dev ? ': sending' : ': confirm in your wallet'), false, true);
  try { const tx = await fn(); t.textContent = label + ': on its way'; const rc = await tx.wait(); last = Date.now(); t.remove(); toast(label + ': done'); return rc; }
  catch (e) { t.remove(); wallet.signer?.reset?.(); toast(label + ' failed. ' + why(e), true); return null; }
}
/**
 * Call `fn` on `contract` after letting it pull `amount` USDC (base units), approving exactly that and only when an
 * earlier approval does not cover it. A quantum-safe account signs the approval and the call together, with one key.
 */
export async function pull(label, amount, contract, fn, args) {
  const cfg = await config(), to = contract.target; amount = BigInt(amount);
  const short = amount > 0n && (await new (E().Contract)(cfg.usdc, ERC20_ABI, wallet.signer.provider).allowance(wallet.account, to)) < amount;
  if (wallet.batch) { const call = (c, f, a) => ({ to: c.target, data: c.interface.encodeFunctionData(f, a) }); return send(label, () => wallet.batch([...(short ? [call(wallet.usdc, 'approve', [to, amount])] : []), call(contract, fn, args)])); }
  if (short && !(await send(`Approve ${usd(amount)} USDC`, () => wallet.usdc.approve(to, amount)))) return null;
  return send(label, () => contract[fn](...args));
}
/** Call the book with something that costs `need` USDC: the balance in the book pays first, the wallet pays the rest. */
export async function pay(label, need, fn, args) {
  const a = await wallet.account$(), gap = BigInt(need) - BigInt(a.cash);
  if (gap <= 0n) return send(label, () => wallet.book[fn](...args));
  if (BigInt(a.wallet) < gap) { toast(`This needs ${usd(gap)} USDC more than you have.`, true); return null; }
  return pull(label, gap, wallet.book, fn, args);
}
/** An order in the words a trader uses: which side it buys or sells, and at what price for that side. */
export function orderText(o) {
  const side = o.shares ? (o.isBid ? 1 : 0) : o.isBid ? 0 : 1, price = side === 0 ? o.price : 1000 - o.price;
  return { verb: o.shares ? 'Sell' : 'Buy', side, name: o.sides[side], price, text: `${o.shares ? 'Sell' : 'Buy'} ${sh(o.amount)} ${o.sides[side]} at ${cents(price)}` };
}
