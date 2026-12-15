// Local development: an anvil chain, a stand-in for USDG, the real contracts, a keeper, a quoter and the site.
// Markets and prices are read from Hyperliquid's public API; nothing here touches Robinhood Chain.
import { ethers } from 'ethers';
import { deployAll, startAnvil, U } from '../scripts/lib.mjs';
import { ERC20_ABI } from '../client/abi.js';

const PORT = process.env.PORT || '8394', RPC_PORT = +(process.env.RPC_PORT || +PORT + 1), CHAIN = 31337;
const anvil = await startAnvil(RPC_PORT, CHAIN);
process.on('exit', anvil.stop); process.on('SIGINT', () => process.exit()); process.on('SIGTERM', () => process.exit());
const provider = new ethers.JsonRpcProvider(anvil.url, CHAIN, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 250 });
// anvil's well-known test accounts
const hd = (i) => ethers.HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, `m/44'/60'/0'/0/${i}`);
const [deployer, alice, sink, keeper, quoter, arbiter] = [0, 1, 2, 3, 4, 5].map((i) => new ethers.NonceManager(hd(i).connect(provider)));
const d = await deployAll(deployer, { usdg: null, arbiter: await arbiter.getAddress(), sink: await sink.getAddress(), window: +(process.env.WINDOW || 120), ruling: 3600, log: (m) => console.log('[dev]', m) });
const usdg = new ethers.Contract(d.usdg, [...ERC20_ABI, 'function mint(address,uint256)'], deployer);
for (const [w, amt] of [[alice, 25_000n], [keeper, 500n], [quoter, 2_000_000n]]) await (await usdg.mint(await w.getAddress(), amt * U)).wait();
await provider.send('evm_setIntervalMining', [1]);
console.log(`[dev] chain ${anvil.url} · test account ${await alice.getAddress()} holds 25,000 USDG`);
Object.assign(process.env, { PORT, CHAIN_ID: String(CHAIN), RPC_URL: anvil.url, BOOK_ADDR: d.book, ORACLE_ADDR: d.oracle, QFACTORY_ADDR: d.qfactory, START_BLOCK: String(d.block), KEEPER_KEY: hd(3).privateKey, ARBITER_KEY: hd(5).privateKey, RELAYER_KEY: hd(6).privateKey, DEV_KEY: hd(1).privateKey, EXPLORER: '' });
await import('../server/index.js');
if (process.env.NO_QUOTER !== '1') {
  const { startQuoter } = await import('./../scripts/quoter.mjs'), { hl } = await import('../server/hl.js');
  startQuoter({ signer: quoter, bookAddr: d.book, usdgAddr: d.usdg, hl, markets: +(process.env.QUOTE_MARKETS || 30), size: 250n, spread: 12, everyMs: 20_000, log: (m) => console.log('[quoter]', m) }).then((q) => console.log('[dev] quoter', q.address, 'is quoting')).catch((e) => console.log('[dev] quoter failed', e.message));
}
