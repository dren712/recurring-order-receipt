# Recurring Order Receipt — Trading & Financial Markets
Receipt for completed Jupiter Recurring (DCA) orders: reconciles every fill on Solana (raw units), prices fills at CoinGecko hourly marks,
compares same budget as one lump buy and as fewer larger buys, refuses unreconciled history. Finding: failed attempts are keeper-paid,
so no "retry tax"; product leads with fill quality vs cadence (default order: one buy would have got 26.2% more ORE).
- Run: `npm start` -> http://localhost:4173 (Node >= 20, no install). Tests: `npm test` (26 pass).
- Research: `../../reports/retry-tax-competition.md`, `trading-track-demand-research.md`.

## P1 Docs: README + REPORT.md still say 18 tests / 120-fill limit / old key default -> update (now 26 tests, 1000-fill limit, pro key default when set).
## P2 Live read of a large (388-fill) order stalled on public RPC: use `SOLANA_RPC_URL` (Helius) and/or batch + concurrency limits; add progress UI.
## P3 Investigate whether Jupiter caps fills at 1000 per order (two orders list exactly 1000); refuse or paginate accordingly.
## P4 Retake screenshots 01–09; video (<= 3 min).
