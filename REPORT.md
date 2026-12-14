# Recurring Order Receipt: build report

Trading & Financial Markets track. Local build only; nothing was published, deployed or submitted.

## What works

- Opens on a recorded mainnet order (50 SOL into ORE, 31 daily buys, 19 Oct to 18 Nov 2026) with no wallet, key or network.
- Reconciles Jupiter's order record against Solana transactions in raw units; refuses the receipt if any check fails.
- Prices each fill against CoinGecko hourly marks and states the resolution and the uncertainty range.
- Replays the same budget as one buy at creation and as fewer, larger buys; shows an indicative Jupiter quote size effect beside it.
- Splits costs into Jupiter's 0.1% fee, the wallet's network fee, and the keeper's network fees.
- Lists failed attempts from the order account's history with fee payer, fee and error.
- Live read of any public wallet's completed orders, with progress.

## Findings that changed the product

- **Failed attempts cost the user nothing.** Across the 8 recorded orders there are 4 failed attempts on 2 orders; none was paid by the user's wallet. All fills were paid by a Jupiter keeper. The "retry tax" framing is dropped.
- **Jupiter's API did not return failed attempts** with `includeFailedTx=true` for these orders, so they are read from the order account's signature history.
- **Cadence result on the default order:** one buy at creation would have bought 26.2% more ORE at marks; merging into 2, 4 or 8-day buys changed the result by +0.2% to +1.2%. A second recorded order (500 USDC into SOL) shows one buy doing 2.8% worse.
- **Fill quality on the default order:** 0.35% below the hourly mark, inside the range the mark moved within the hour, so not distinguishable from timing.

## Tested, with evidence

| What | Evidence |
|---|---|
| Arithmetic, refusals, key routing, and server | `npm test`: 26 pass, 0 fail. Covers exact raw amounts, flat/rising/falling price paths with hand-computed results, consolidation losing, identical percentage fee across cadences, zero fees, reconciliation mismatches, missing/truncated/incomplete history, stray failed transactions, mark gaps and unavailable marks, CoinGecko Pro/Demo key routing and >365-day pricing (mocked), 300-fill/1000-limit handling and retries, `resultLine`, and server routes (`/api/fixture/refused`, `/api/samples`, `/og.png`, share meta) |
| Recorded mainnet orders | All 8 reconcile to the raw unit in the test suite; receipts recompute identically from stored inputs |
| Live path | A live read of a 30-fill order returned the same cadence figures as its recorded copy; a 2-fill live read through the UI is in screenshot 09 |
| UI at 1280 px and 390 px | Screenshots 01 to 13 (including keyboard focus, copy result line, and refused-order fixture); no horizontal page overflow and no console errors in any of them |
| States | Recorded, live, comparison withheld (order older than CoinGecko's public window), refused fixture (`/api/fixture/refused`), invalid address, wallet with no orders |

## Not tested

- Keyboard-only use, screen readers, and a real touch device. Controls are native buttons, a form and a details element, but this was not exercised.
- A real order failing reconciliation in the UI: no real order failed reconciliation, so that state is demonstrated via the refused fixture (`/api/fixture/refused`, screenshots 12–13) and covered by tests.
- CoinGecko with a live API key (none available): `COINGECKO_API_KEY` (Pro default, `pro-api.coingecko.com`, `x-cg-pro-api-key`) and `COINGECKO_API_PLAN=demo` are tested with mocked responses only, not against the live Pro API.
- Orders above `MAX_LIVE_FILLS` (1000) on the live path, and a 388-fill order with failed attempts that was too slow to record on the public RPC (the 300-fill path and 1000-fill limit are tested with mocked RPC/CoinGecko).
- Price-based recurring orders, and orders still running.
- Behaviour under sustained RPC or CoinGecko rate limiting beyond the built-in retries.

## Known limits

- The cadence table is a simulation at hourly marks and ignores price impact during the order.
- One failed attempt was paid by a signer that did not also pay for a fill on that order; it is labelled "another signer", not "keeper".
- Jupiter documents the Recurring V1 API as no longer actively maintained.

## Competition

Supplied list (worth-it, exit-index, Realizable, tailsweep, receipts, venier, fillcheck, SecondLook, chenh): no direct duplicate.

Closest overlaps found: `zero-bots/swap-receipt`, `Naazimsnh02/fill-report`, `AlgofootPrint/Slipmark`, `JUNHAK-LEE/sol-ledger`, solanawaste.com, and several DCA backtesters. None reads the recurring order itself, ties failed attempts to the order account with their payer, or replays a real order's budget on other cadences. The README has a comparison table.

Angle change: from "what failed retries cost a wallet" to "a reconciled receipt for one completed recurring order, to decide on renewal".

## Run steps

```
unzip recurring-order-receipt.zip && cd recurring-order-receipt
npm test
npm start        # then open http://localhost:4173
```

Node.js 20 or newer; no install step and no keys. Optional settings: copy `.env.example` to `.env`.

## Still needed for submission (not done, by instruction)

Public GitHub repo, live demo deployment, video of 3 minutes or less.
