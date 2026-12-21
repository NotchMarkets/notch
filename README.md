# NOTCH

An order book on Ink for every outcome market on Hyperliquid.

Hyperliquid lists outcome markets under HIP-4: questions with two sides, priced between 0 and 1 and settled to a fraction. NOTCH gives each of them a book in a contract on Ink, under the same id and with the same two sides. The list of outcomes, the reference price and the result come from Hyperliquid. Orders, matching, custody and payouts happen in the contract, in USDC, with gas paid in ETH.

## The contracts

Three contracts, none with an owner, a pause or an upgrade. What the constructor sets is set for good.

| contract | what it does |
| --- | --- |
| [`OutcomeBook`](contracts/src/OutcomeBook.sol) | One limit order book per outcome id. It holds the USDC, the shares and every open order, and matches them by price, then by time. |
| [`MirrorOracle`](contracts/src/MirrorOracle.sol) | Carries a result from Hyperliquid to Ink behind a bond that anyone can post and anyone can challenge. |
| [`HashAccountFactory`](contracts/src/HashAccount.sol) | Creates accounts that are controlled by one-time hash keys instead of a wallet. |

**A dollar has two sides.** One share of each side is a pair, and every pair is backed by 1 USDC inside the book. Two buyers whose prices add up to a dollar mint a pair. Two sellers retire one. A buyer and a seller pass a share along. Anyone can split 1 USDC into a pair or merge a pair back, with no fee. At any moment the book's USDC balance equals the free balances, the pairs and the open orders added together, and the test suite checks that sum after every action.

**Prices** run from 0.1¢ to 99.9¢ in steps of 0.1¢. The smallest order is 1 share. An order can rest, fill now or be refused if it would trade at once (post only). A trade happens at the resting order's price.

**One fee.** The order that trades at once pays 1% of the cheaper side, `min(p, 1 - p)`, for each share. Resting orders, splits, merges, cancels, withdrawals and redemptions pay nothing.

**Settlement.** When Hyperliquid settles an outcome, anyone reports the value with a 10 USDC bond. Trading in that market stops and a two hour window opens.

- Nobody challenges: the result is final, the bond goes back, shares redeem for USDC.
- Somebody challenges, with a bond of the same size: the arbiter has three days to rule. Whoever gave the right value receives both bonds. If Hyperliquid has not settled the outcome yet, the report is dismissed, half of the reporter's bond goes to the challenger and trading reopens.
- The arbiter stays silent: the market settles at one half and both bonds go back.

The arbiter can act on challenged reports only. It cannot report, cannot change a final result and has no access to the book.

## The server

`server/` serves the site, reads Hyperliquid's public info API and reads the contracts through Multicall3. It keeps no balances and no ledger: switch it off and everything still works against the contracts directly. With a key for each job it can also run:

- **the keeper**, which reports results for markets that hold money here, challenges reports that differ from Hyperliquid's and finalizes the right ones;
- **the arbiter**, which rules on challenged reports from Hyperliquid's published result;
- **the relay**, which pays the gas for calls signed by quantum-safe accounts. It can carry a signed call or leave it, never change it.

`scripts/quoter.mjs` is a separate bot that keeps a bid and an offer around Hyperliquid's mid price with its own wallet. Ctrl+C takes its quotes back before it stops.

## Agents

The server speaks [MCP](https://modelcontextprotocol.io) over HTTP at `/mcp`, with 11 tools: search markets, read a book, rank the gaps to Hyperliquid, read an account, and build orders, cancels, redemptions and withdrawals for a wallet to sign. `agent/notch-agent.mjs` is a command line kit and a library for an agent that trades with no wallet at all:

```
node agent/notch-agent.mjs new
node agent/notch-agent.mjs markets btc
node agent/notch-agent.mjs buy <market> yes 42 100
```

The kit builds every call itself, compares it with what the server proposes and signs only what it built.

## Quantum-safe accounts

A wallet signature rests on elliptic curves. A NOTCH quantum-safe account rests on keccak256 alone: it is a contract controlled by 256 one-time keys (Winternitz, w = 16) under a Merkle root. A signature is 2,144 bytes and each key signs once. The last key of a set installs the next set. The keys are made in the browser or by the agent kit and never leave that machine.

The account protects what the account holds. Ink, Ethereum and USDC use their own cryptography.

## Run it locally

Node 22 or newer and [Foundry](https://getfoundry.sh).

```
npm install
npm run build     # compiles the contracts
npm run dev       # local chain, contracts, keeper, relay, quoter and site on http://localhost:8394
npm test          # every suite below except the fork check
```

`npm run dev` reads live markets and prices from Hyperliquid and trades them on a chain on your machine. The site offers a funded local wallet there, so no browser wallet is needed.

| suite | what it covers |
| --- | --- |
| `cd contracts && forge test` | 28 tests. Two of them play 2,000 random sessions each, with four traders and up to 70 moves a session, and check after every move that the book holds exactly what it owes |
| `node test/hl.test.mjs` | the Hyperliquid reader, against a saved copy of the real market list |
| `node test/unit.mjs` | limits, formats, headers, and the server with no contracts configured |
| `node test/e2e.mjs` | trading, settlement, disputes, keeper, arbiter, quoter, API and pages, with Hyperliquid's answers under the test's control |
| `node test/agent.mjs` | the agent kit and all 11 MCP tools |
| `node test/quantum.mjs` | one-time keys, rotation, and what a forged or repeated signature meets |
| `node test/relay.mjs` | the relay and its limits |
| `npm run test:fork` | the contracts with the real USDC, on a private copy of Ink |

## Deploy

```
node scripts/deploy.mjs --keys=<file>          # checks everything, prints addresses and cost, sends nothing
node scripts/deploy.mjs --keys=<file> --yes    # deploys and writes deployments/57073.json
npm run verify                                 # publishes the source on Sourcify
```

The key file holds `DEPLOYER_KEY`, `SINK` and `ARBITER`, one `NAME=value` per line; environment variables with the same names work too. `SINK` receives the taker fee and `ARBITER` rules on challenged reports. A run that stops halfway continues where it stopped.

Until `deployments/57073.json` exists the site shows live markets and says that trading is not open yet.

`npm run configure -- --site=example.xyz --x=@handle --repo=owner/name --ca=0x…` writes `project.json`, the one place the server, the site and the agent kit read those from.

## Server environment

Nothing is required: with no variables set, the server mirrors Hyperliquid's markets and reads Ink through its public endpoints.

| variable | meaning |
| --- | --- |
| `PORT` | HTTP port. 8394 by default, 8080 in the Docker image |
| `RPC_URL` | one or more Ink RPC addresses, comma separated; the next is asked when one refuses, and the first again a minute later. Ink's public QuickNode and Gelato endpoints by default |
| `LOG_RANGE` | the most blocks one log request asks for: 10,000 by default, which QuickNode's public endpoint answers (Gelato's answers 1,000, and a smaller range is tried when one is refused) |
| `PUBLIC_RPC_URL` | the address given to browsers and wallets. Keep provider keys out of it |
| `KEEPER_KEY` | runs the keeper. Needs ETH on Ink for gas and USDC for bonds |
| `ARBITER_KEY` | runs the arbiter. Must be the key of the address the oracle was deployed with |
| `RELAYER_KEY` | pays the relay's gas. Falls back to the keeper's key |
| `BOOK_ADDR`, `ORACLE_ADDR`, `QFACTORY_ADDR`, `START_BLOCK` | override `deployments/<chain id>.json` |
| `CHAIN_ID`, `NETWORK`, `EXPLORER` | 57073, Ink and its explorer by default |
| `SITE_URL`, `X_URL`, `GH_URL`, `NOTCH_TOKEN` | override `project.json` |
| `DATA_PATH` | a file that remembers the titles of settled markets between restarts |
| `VOID_OUTCOMES` | comma separated ids that Hyperliquid took off its list without a result. The keeper reports one half for them |
| `RATE_PER_MIN` | requests per minute and address, 300 by default |
| `RELAY_PER_MIN`, `RELAY_PER_DAY`, `RELAY_CREATES_PER_DAY` | relay limits per account and per caller: 10, 400 and 6 by default |
| `RELAY_ALL_PER_MIN`, `RELAY_ALL_PER_DAY`, `RELAY_ALL_CREATES_PER_DAY` | relay limits for everybody together: 90, 4,000 and 300 by default |

`docker build -t notch . && docker run -p 8080:8080 notch` runs the same server.

## Good to know

- The result of a market is Hyperliquid's result. NOTCH carries it and does not judge it.
- USDC on Ink is issued by Circle on Ink itself, not bridged. Circle can pause it, freeze an address or upgrade the token contract.
- Ink charges gas in ETH, plus a small fee for posting each transaction to Ethereum, taken from the same balance.
- A report stops trading in its market for as long as the window is open. Reporting early costs half the bond once it is challenged.
- The contracts have not been audited by a third party. Read them: they are short.

## Licence

[MIT](LICENSE). NOTCH is an independent project. It is not run or endorsed by Hyperliquid, Ink, Kraken or Circle. The fonts in `client/vendor/fonts` are under the SIL Open Font License, and three.js and ethers are MIT.
