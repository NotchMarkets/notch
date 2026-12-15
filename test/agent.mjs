// Agent path, end to end on a local chain with Hyperliquid's live data: an MCP client lists the tools, finds a market
// with a book, asks for an order, signs the returned transactions with its own key and reads the position back.
//   node test/agent.mjs
import { ethers } from 'ethers';
import { BASE, checks, startStack } from './stack.mjs';

const ok = checks(); let rid = 0;
const post = (body) => fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const rpc = async (method, params) => (await post({ jsonrpc: '2.0', id: ++rid, method, params })).json();
const call = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); return { err: !!r.result.isError, text: r.result.content[0].text, json: r.result.isError ? null : JSON.parse(r.result.content[0].text) }; };

const { market: found, cfg, stop } = await startStack();
try {
  const listed = await call('search_markets', { has_book: true, limit: 100 }), market = listed.json.markets.find((m) => m.id === found.id);
  ok(market && market.best_offer_cents && market.best_bid_cents && market.hyperliquid_cents !== null, 'search_markets finds a market with a book and its Hyperliquid price');
  const none = await call('search_markets', { query: 'zzzz no such market' }); ok(none.json.count === 0, 'and nothing for a nonsense query');

  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  ok(init.result.serverInfo.name === 'notch' && init.result.capabilities.tools && /Robinhood Chain/.test(init.result.instructions), 'initialize answers');
  ok((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status === 202, 'a notification gets 202');
  const list = (await rpc('tools/list')).result.tools;
  ok(list.length === 11 && list.every((t) => t.inputSchema.type === 'object' && t.description.length > 20), 'eleven described tools');
  ok((await rpc('nope')).error.code === -32601, 'unknown method is refused');
  ok((await rpc('tools/call', { name: 'nope' })).error.code === -32602, 'unknown tool is refused');
  ok((await (await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }])).json()).length === 2, 'a batch is answered');
  ok((await fetch(BASE + '/mcp')).status === 405, 'GET is refused');

  const provider = new ethers.JsonRpcProvider(cfg.rpcUrl, cfg.chainId, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 250 }), agent = new ethers.NonceManager(new ethers.Wallet(cfg.devKey, provider)), who = await agent.getAddress();
  const send = async (txs) => { for (const t of txs) await (await agent.sendTransaction({ to: t.to, data: t.data })).wait(); };

  const mk = await call('get_market', { market: market.id });
  ok(mk.json.book.offers.length && mk.json.sides.length === 2 && mk.json.settlement === 'open', 'get_market returns the book');
  ok((await call('get_market', { market: 'x' })).err, 'and refuses something that is not an id');
  const edge = await call('get_edge', { limit: 5 }), gaps = edge.json.sides.map((x) => x.gap_after_fee_cents);
  ok(gaps.length && gaps.every((g, i) => !i || g <= gaps[i - 1]), 'get_edge ranks sides by their gap');
  const before = await call('get_account', { address: who });
  ok(before.json.usdg_in_wallet === 25000 && !before.json.positions.length, 'the agent starts with 25,000 USDG and no shares');

  const order = (o) => call('build_order', { address: who, market: market.id, side: 'yes', action: 'buy', price_cents: 50, shares: 10, ...o });
  for (const [what, o] of [['a bad side', { side: 'maybe' }], ['a bad action', { action: 'short' }], ['a price of 100', { price_cents: 100 }], ['a price of zero', { price_cents: 0 }], ['less than one share', { shares: 0.5 }], ['shares it does not hold', { action: 'sell' }], ['an order it cannot pay for', { price_cents: 99, shares: 1e7 }], ['an outcome nobody lists', { market: 99999999 }], ['a bad address', { address: '0x12' }]]) ok((await order(o)).err, what + ' is refused');

  const px = mk.json.book.offers[0].price_cents, buy = await order({ price_cents: px, shares: 100 });
  ok(!buy.err && buy.json.transactions.length === 2 && buy.json.transactions[0].to === cfg.usdg && buy.json.transactions[1].to === cfg.book && buy.json.transactions.every((t) => t.chainId === cfg.chainId && t.value === '0x0'), 'buy returns an approval and the order');
  await send(buy.json.transactions);
  const after = await call('get_account', { address: who }), pos = after.json.positions.find((p) => p.market === market.id);
  ok(pos && pos[mk.json.sides[0]] === 100, 'the agent holds 100 shares after signing');
  const paid = before.json.usdg_in_wallet - after.json.usdg_in_wallet - after.json.usdg_in_book; ok(paid > 0 && paid <= buy.json.summary.pays_usdg + buy.json.summary.fee_at_most_usdg + 1e-6, 'and paid no more than the summary said');

  await send((await order({ price_cents: 1, shares: 50 })).json.transactions);
  const open = (await call('get_account', { address: who })).json.orders;
  ok(open.length === 1 && open[0].price_cents === 1 && open[0].shares === 50 && open[0].action === 'buy', 'a resting bid shows in get_account');
  ok((await call('build_cancel', { order_ids: [] })).err, 'cancelling nothing is refused');
  await send((await call('build_cancel', { order_ids: [open[0].order_id] })).json.transactions);
  ok(!(await call('get_account', { address: who })).json.orders.length, 'the cancel went through');

  const sell = await order({ action: 'sell', price_cents: 0.1, shares: 100, fill_now_only: true });
  ok(!sell.err && sell.json.transactions.length === 1, 'sell returns one transaction');
  await send(sell.json.transactions);
  const end = await call('get_account', { address: who });
  ok(!end.json.positions.find((p) => p.market === market.id) && end.json.usdg_in_book > 0, 'the shares were sold into the book for USDG');
  ok((await call('build_withdraw', { amount_usdg: 0 })).err, 'withdrawing nothing is refused');
  await send((await call('build_withdraw', { amount_usdg: end.json.usdg_in_book })).json.transactions);
  ok((await call('get_account', { address: who })).json.usdg_in_book === 0, 'the balance was withdrawn');
  ok((await call('build_redeem', { market: market.id })).err, 'redeem is refused before a final result');
  console.log(`agent: ${ok.n} checks passed`);
} catch (e) { console.error(e.message, e.cause?.code || e.cause?.message || ''); process.exitCode = 1; } finally { stop(); }
process.exit();
