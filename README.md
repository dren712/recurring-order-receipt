# Recurring Order Receipt

Before you renew a Jupiter Recurring order, see what the last one actually delivered. This is for people who buy on a schedule and want to decide whether to keep that schedule or change it.

[Open the live receipt](https://recurring-order-receipt-long-tail.vercel.app)

Pick a completed recurring order and the app shows, for that order only:

- **What you received**, with every fill checked against its Solana transaction in raw token units.
- **Fill quality**: each fill against the CoinGecko mark at that moment, with the mark's resolution stated.
- **Who paid what**: Jupiter's 0.1% fee, the one network fee your wallet paid, and the network fees the keeper paid.
- **Failed attempts** on that order and who paid for them.
- **The same budget on other cadences**: one buy at order creation, and fewer, larger buys.

It is read-only. There is no wallet connection, no signing, and no forecast.

Built for the CoinGecko x Superteam "Long Tail" hackathon, Trading & Financial Markets track.

## Run it

Requires Node.js 20 or newer. There are no dependencies to install.

```
npm test     # arithmetic and refusal tests
npm start    # http://localhost:4173
```

The page opens on a recorded mainnet order, so it works with no wallet, no key and no network. Paste any public wallet address to read its completed orders live.

Optional settings are in [`.env.example`](.env.example). Copy it to `.env` for local configuration. Keep provider keys on the server; only enter a public wallet address in the browser.

## How it works

The browser shows a recorded order first. For a live lookup, the server fetches the wallet's completed orders from Jupiter, checks the fill transactions on Solana, then uses historical CoinGecko prices to compare the same budget on other schedules. The receipt separates what actually happened from what the alternatives would have cost. The devnet attestation is an optional signed record of a receipt, not an input to the calculation.

## Screenshots

| | |
|---|---|
| ![Receipt, desktop](screenshots/01-receipt-desktop.png) | ![Receipt, phone](screenshots/02-receipt-phone.png) |
| Receipt for a recorded 50 SOL into ORE order | The same receipt at phone width |
| ![Failed attempts](screenshots/03-failed-attempts-keeper-paid.png) | ![Consolidation loses](screenshots/04-consolidation-loses.png) |
| An order with failed attempts, paid by the keeper | An order where one buy would have done worse |
| ![Marks unavailable](screenshots/05-marks-unavailable-refusal.png) | ![No orders](screenshots/07-wallet-with-no-orders.png) |
| Comparison withheld: order is older than CoinGecko's public window | A wallet with no completed orders |

## What we found: the keeper pays for failed attempts

The idea started as a "retry tax": what do failed recurring-buy attempts cost you? On mainnet the answer is nothing. In every order recorded here, each fill and each failed attempt has a fee payer that is not the user's wallet (a Jupiter keeper). The user signs and pays for one transaction, the one that opens the order, and the rent deposit comes back when the order closes.

So the product does not claim a retry tax. It leads with fill quality and cadence, and shows failed attempts with their real payer so the user can see that for themselves.

Jupiter's `getRecurringOrders` was called with `includeFailedTx=true` but returned only fills for the orders checked. Failed attempts are therefore read from the order account's own signature history on Solana.

## How CoinGecko API is used

[Data by CoinGecko API](https://www.coingecko.com/en/api).

CoinGecko is the price reference for every comparison. Without it there is no fill quality figure and no cadence table.

| Endpoint | Used for |
|---|---|
| `/coins/{id}/market_chart/range` | USD marks for both tokens over the order's dates. Requested in windows of at most 80 days, which CoinGecko serves at hourly granularity. |
| `/coins/solana/contract/{mint}` | Mapping a Solana mint to a CoinGecko coin id. SOL, USDC and USDT are mapped without a call. |

How a mark is made:

- The mark at a fill is interpolated between the two nearest CoinGecko points. The exchange rate between the two tokens is the ratio of their USD marks.
- The range between those two points is shown as the uncertainty. A fill inside that range is reported as indistinguishable from timing.
- The resolution in the data (hourly for the bundled orders) is stated next to every figure that depends on it.
- A mark is never extrapolated. If a fill falls outside the series, or in a gap wider than 2.5 times the resolution, the comparison is withheld.
- The public API (`api.coingecko.com`) serves the past 365 days. Older orders show their fills and fees but no price comparison, and say why. Set `COINGECKO_API_KEY` to use a key; it stays on the server. When a key is set, `COINGECKO_API_PLAN=pro` is the default (`pro-api.coingecko.com` with `x-cg-pro-api-key`); set `COINGECKO_API_PLAN=demo` for a Demo key (`api.coingecko.com` with `x-cg-demo-api-key`, still limited to 365 days). With a key configured, even recorded orders older than 365 days have their marks fetched live on the server.

The receipt shows the historical CoinGecko prices in its fill comparisons and uses the same price series for the alternative schedules.

## Solana integration

| Source | Call | Used for |
|---|---|---|
| Jupiter Recurring API | `GET /recurring/v1/getRecurringOrders` | The wallet's completed (and active count) orders and each fill: amounts, fee, keeper, transaction id (`lite-api.jup.ag` by default, or `api.jup.ag` with `JUPITER_API_KEY`) |
| Solana mainnet RPC | `getTransaction` | For every fill, open, close, and failed tx: fee payer, network fee, the order account's token spend, the wallet's token receipt, the fee transfer, block time (`SOLANA_RPC_URL`, default `https://api.mainnet-beta.solana.com`, paced by `SOLANA_RPC_INTERVAL_MS`, default 280 ms) |
| Solana mainnet RPC | `getSignaturesForAddress` on the order account | Complete history of the order (1000-signature pages, up to 3000), including failed transactions |
| Jupiter Swap API | `GET /swap/v1/quote` | Indicative price at larger sizes, taken now |

Jupiter documents the Recurring V1 API as no longer actively maintained. It still serves completed order history, which is what this app reads.

### Receipt attestation and mainnet fork

The Jupiter + CoinGecko audit is computed off-chain. The Anchor program stores the signer, SHA-256 receipt hash, summary, and timestamps on-chain. Each `(order, attestor)` has its own immutable account. The program does not verify Jupiter order ownership, the audit calculation or its price source. The read-only app checks Devnet for the order wallet's attestation; it does not ask you to connect a wallet or sign anything.

**Devnet:** [Program `3C89nsHDZRJoWEdBsfpCydkCsdb5sFxbWtmX5wFfYezU`](https://solscan.io/account/3C89nsHDZRJoWEdBsfpCydkCsdb5sFxbWtmX5wFfYezU?cluster=devnet) · [Confirmed demo transaction](https://solscan.io/tx/59SUdZ9xVted2sM4tBf5iRr8dgo2t1MFUG9GoNAnWEFpUKWAagRL7p8ppHrpf774rPXPfUH8EP5EPdC3efzEPbZS?cluster=devnet) · [Attestation PDA](https://solscan.io/account/EXLvATQEUiCD9r53hgT8RL16wsBaupbhqMkWy1AfpU9U?cluster=devnet). The demo deployer signed this attestation at slot 533470396, so it is not displayed as an attestation by the order wallet in the [live app](https://recurring-order-receipt-long-tail.vercel.app/).

**Mainnet fork (local only):** Solana Test Validator cloned these accounts from mainnet:

| Account | Address |
|---|---|
| Order wallet | `8koTCp2DEgt2jmjevdAnpy436Rt7RF72mqNh4m1LfbMF` |
| USDC input mint | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGkZwyTDt1v` |
| Wrapped SOL output mint | `So11111111111111111111111111111111111111112` |
| Jupiter DCA program | `DCA265Vj8a9CEuX1eb1LWRnDT7uK6q1xMipnNyatn23M` |
| Jupiter DCA program data | `CzZ4TUscQKuLkyn6RKdoQF27aUPuztEeYoNpLRXSypMM` |

The completed order account, `711G1cR1HmvjTzFidvox8qL1PKGbm8vPYYDRWK4ufrNb`, was closed on mainnet. The demo uses the bundled mainnet fill history; the demo deployer signed, not the original order wallet. The local transaction is not published on Solscan or mainnet.

| Fork result | Value |
|---|---|
| Transaction, slot | `5SoCGTfaGQHCxg2yZ7VBL9A7AkAGYRW7V16rsX6FwdjA8Khs631py4QUF8BkiDxyH2124sDYyP5TLGJaw5z5Ypb5`, 154 |
| Attestation PDA, bump | `EXLvATQEUiCD9r53hgT8RL16wsBaupbhqMkWy1AfpU9U`, 255 |
| Attestor | `5Hrw9FFZeztoun1GQy9A1z5YZJ4ATr4ADt591XyR2wyu` |
| Receipt SHA-256 | `dd94145e9a15d137b065114b1a7cffb1426bbae37eef507d658dee908840ab16` |
| Fills; raw input / output | 2; 500000000 / 5388488689 |
| Lump-sum delta; CoinGecko data timestamp | −280 bps; 2026-03-26 02:00:00 UTC |
| Attested at | 2026-12-15 20:52:13 UTC |

Build the local-test binary with Solana 2.1.21's `cargo-build-sbf --manifest-path programs/receipt-attestation/Cargo.toml`, then run `cargo test` for the LiteSVM suite. Devnet requires SBPF v3 for new deployments: use cargo-build-sbf 4.6.0 with `--arch v3 --optimize-size --manifest-path programs/receipt-attestation/Cargo.toml --sbf-out-dir target/devnet` to build the separate deploy binary. After deploying to a local validator or Devnet, use `node scripts/attest-receipt.mjs --help` for the demo sender (Node and Solana CLI, no npm dependencies). It hashes the JSON receipt recomputed from the selected bundled order and records the last timestamp covered by both bundled CoinGecko series.

## Reconciliation and refusals

A receipt is produced only if all of these hold. Otherwise the app says which check failed and shows no totals, prices or comparisons.

1. Every entry Jupiter lists for the order is a fill, and there is at least one.
2. No fill transaction is listed twice, and every fill trades the order's token pair.
3. Fill inputs sum exactly to the order's spent amount; fill outputs sum exactly to its received amount.
4. Each fill's Solana transaction exists, succeeded, references the order account, was paid by the keeper Jupiter names, has a block time within 120 seconds of Jupiter's, moved exactly the stated input out of the order account and exactly the stated output to the wallet, and contains the fee transfer.
5. The opening transaction exists, succeeded, was paid by the wallet, and deposited the stated budget.

Other refusal paths:

| Situation | What the app does |
|---|---|
| Order account history missing, truncated, or missing a known fill | Failed attempts marked "Not checked"; none are claimed |
| A failed transaction that does not touch the order account | Never counted |
| CoinGecko mark missing, gapped, outside the public window, token not listed, or rate-limited | Fills and fees shown; fill quality and cadence comparison withheld with the reason |
| No Jupiter quote at a size | "No quote" in that cell |
| Jupiter API or RPC unreachable | No receipt; an error that says what was not read |
| Wallet has no completed orders | Says so, and mentions running orders if any |
| Order larger than `MAX_LIVE_FILLS` (1000) | Live read declined |

## Data states

Every number carries one of these labels in the UI.

| Label | Meaning |
|---|---|
| Recorded | Real mainnet data saved in `data/sample/`. Raw inputs are stored, not results; the receipt is recomputed on every load. |
| Live read | Fetched from Jupiter, Solana and CoinGecko when you asked. |
| Checked on Solana | Matched against transaction data in raw units. |
| Simulated | The cadence table: same budget and fee rate, priced at CoinGecko marks. Not fills. |
| Indicative | Jupiter quotes taken now, not during the order. Shown beside the simulation, not added into it. |
| Unavailable / Not checked / Refused | The number could not be supported, with the reason. |

## The arithmetic

- **Jupiter fee rate** = fee / (net output + fee), summed over fills in raw units.
- **Fill quality** = gross output actually delivered / gross output at CoinGecko marks − 1, where gross at marks = Σ input × (input USD mark / output USD mark) at each fill time.
- **Your cadence at marks** = Σ input × mark ratio × (1 − fee rate).
- **One buy** = budget × mark ratio at the opening transaction's block time × (1 − fee rate).
- **Fewer, larger buys** = fills merged in groups of 2, 4 and 8; each merged buy happens on the first date of its group, so money is never committed later than it really was.
- **Size effect** = rate of a Jupiter quote at the larger size / rate at the suborder size − 1.

The percentage fee is the same on every row, and the wallet's network cost is one opening transaction on every row. Only the price path and the size effect differ.

The cadence rows are all priced at marks, including "your order", so they are comparable with each other. The gap between your real fills and marks is reported separately as fill quality.

## Bundled orders

Eight completed orders from two public wallets, recorded from mainnet on 12 Dec 2026 with `npm run record -- <wallet>`. They were found by scanning the Jupiter DCA program's recent transactions. Among them:

- SOL into ORE, 31 daily buys, 19 Oct to 18 Nov 2026 (the default view).
- USDC into SOL, two weekly buys, where one buy at creation would have done worse.
- Two older orders with failed attempts, each paid by a signer other than the wallet.
- Four orders older than CoinGecko's public window, which show the withheld-comparison state.

## How this differs from nearby projects

| Project | What it does | What this adds |
|---|---|---|
| swap-receipt | Receipts for a wallet's swaps against CoinGecko candles, with failed-transaction costs | Reads the recurring order itself, ties failed attempts to the order account, shows the payer, and replays the same budget on other cadences |
| fill-report | Execution-cost breakdown of swaps | Order-level view for recurring buys, with fee payer and cadence |
| Slipmark | A wallet-level cost index | One order, reconciled to the raw unit, with a refusal if it does not reconcile |
| sol-ledger | Wallet balance reconciliation including failed-transaction fees | Recurring orders, where failed attempts are paid by the keeper and so are not a wallet cost |
| solanawaste.com | SOL spent on failed transactions | Shows that for recurring orders this cost falls on the keeper, per transaction |
| DCA backtesters | Hypothetical daily, weekly or lump-sum strategies | Starts from an order that really ran and the fills it really got |

## Security and limits

- You do not connect a wallet, approve a transaction, or enter a private key. The live lookup sends the public address you provide to the server. Keep any provider keys in the server environment.

- Time-based recurring orders only (`recurringType=time`).
- The cadence table is a simulation at hourly marks. It ignores price impact during the order; the size effect column uses today's liquidity.
- Hourly marks cannot resolve differences smaller than the hourly move, and the receipt says so when a result is inside that range.
- The public Solana RPC is rate-limited: each fill is one RPC call (default `SOLANA_RPC_INTERVAL_MS=280`, so 1000 fills take about five minutes on the public RPC), and orders larger than `MAX_LIVE_FILLS` (1000) are declined. Set `SOLANA_RPC_URL` to a faster endpoint if needed.
- A failed attempt's payer is labelled "keeper" only if the same wallet also paid for one of the order's fills; otherwise it is "another signer".
- It describes one finished order. It does not predict the next one.

## Layout

```
src/domain/     pure arithmetic: amounts, marks, reconcile, compare, receipt
src/adapters/   Jupiter, Solana RPC, CoinGecko
src/pipeline.js gathers inputs for one order
src/server.js   static UI and JSON API
public/         the page
data/sample/    recorded mainnet inputs
scripts/        record-sample.mjs
test/           node:test suite
```

MIT licence.
