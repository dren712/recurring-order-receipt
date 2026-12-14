// Synthetic inputs for arithmetic tests only. Nothing here is shown in the app; the app's sample is recorded mainnet data.

export const USER = 'UserWa11etUserWa11etUserWa11etUserWa11etUser';
export const KEEPER = 'KeeperKeeperKeeperKeeperKeeperKeeperKeeperKe';
export const ORDER = 'OrderAccountOrderAccountOrderAccountOrderAcc';
export const IN = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'; // 6 decimals
export const OUT = 'OutTokenOutTokenOutTokenOutTokenOutTokenOutT'; // 8 decimals
const H = 3600_000;
export const T0 = Date.UTC(2026, 9, 1, 12, 0, 0);

const ui = (raw, d) => {
  const s = String(raw).padStart(d + 1, '0');
  const frac = s.slice(-d).replace(/0+$/, '');
  return frac ? `${s.slice(0, -d)}.${frac}` : s.slice(0, -d);
};

// prices: output-token USD price at each daily fill (input token is $1). feeBps: Jupiter fee on gross output.
export function makeInputs({ prices = [10, 10, 10, 10], perFillRaw = 100_000_000n, feeBps = 10n, fillVsMarkBps = 0n, networkFee = 5000, failed = [], openPrice = prices[0] } = {}) {
  const n = prices.length;
  const trades = [];
  const txs = {};
  const sigs = [];
  let sumOut = 0n;
  for (let i = 0; i < n; i++) {
    const tMs = T0 + i * 24 * H;
    // gross output in raw units (8 decimals) from input in raw units (6 decimals) at price p, shifted by fillVsMarkBps
    const gross = (perFillRaw * 100n * 10000n * (10000n + fillVsMarkBps)) / (BigInt(Math.round(prices[i] * 10000)) * 10000n);
    const fee = (gross * feeBps) / 10000n;
    const net = gross - fee;
    sumOut += net;
    const txId = `fill${i}`;
    trades.push({
      orderKey: ORDER, keeper: KEEPER, inputMint: IN, outputMint: OUT,
      inputAmount: ui(perFillRaw, 6), outputAmount: ui(net, 8), rawInputAmount: String(perFillRaw), rawOutputAmount: String(net),
      feeMint: OUT, feeAmount: ui(fee, 8), rawFeeAmount: String(fee), txId, confirmedAt: new Date(tMs).toISOString(), action: 'Fill',
    });
    txs[txId] = {
      signature: txId, blockTime: tMs / 1000, err: null, errorText: null, fee: networkFee, payer: KEEPER,
      accounts: [KEEPER, ORDER, USER], lamports: [{ account: KEEPER, delta: String(-networkFee) }],
      tokens: [
        { account: 'a', owner: ORDER, mint: IN, delta: String(-perFillRaw) },
        { account: 'b', owner: USER, mint: OUT, delta: String(net) },
        ...(fee > 0n ? [{ account: 'c', owner: 'FeeVault', mint: OUT, delta: String(fee) }] : []),
      ],
    };
    sigs.push({ signature: txId, err: null, blockTime: tMs / 1000 });
  }
  const total = perFillRaw * BigInt(n);
  const openT = T0 - 2000;
  txs.open = {
    signature: 'open', blockTime: openT / 1000, err: null, errorText: null, fee: networkFee, payer: USER, accounts: [USER, ORDER],
    lamports: [{ account: USER, delta: String(-networkFee - 5_000_000) }, { account: ORDER, delta: '5000000' }],
    tokens: [{ account: 'a', owner: ORDER, mint: IN, delta: String(total) }, { account: 'u', owner: USER, mint: IN, delta: String(-total) }],
  };
  sigs.push({ signature: 'open', err: null, blockTime: openT / 1000 });
  failed.forEach((f, i) => {
    const sig = `failed${i}`;
    txs[sig] = { signature: sig, blockTime: T0 / 1000 + 60 + i, err: { InstructionError: [3, { Custom: 6001 }] }, errorText: 'custom program error: 0x1771', fee: f.fee, payer: f.payer, accounts: [f.payer, ORDER, USER], lamports: [{ account: f.payer, delta: String(-f.fee) }], tokens: [] };
    sigs.push({ signature: sig, err: txs[sig].err, blockTime: txs[sig].blockTime });
  });
  const order = {
    userPubkey: USER, orderKey: ORDER, inputMint: IN, outputMint: OUT,
    inDeposited: ui(total, 6), inWithdrawn: '0', rawInDeposited: String(total), rawInWithdrawn: '0', cycleFrequency: '86400',
    inAmountPerCycle: ui(perFillRaw, 6), inUsed: ui(total, 6), outReceived: ui(sumOut, 8), rawInUsed: String(total), rawOutReceived: String(sumOut),
    openTx: 'open', closeTx: null, userClosed: false, createdAt: new Date(openT).toISOString(), trades: [...trades].reverse(),
  };
  // Hourly marks from two days before to two days after; output price steps to each day's price at the fill hour.
  const input = [];
  const output = [];
  for (let t = T0 - 48 * H; t <= T0 + (n + 1) * 24 * H; t += H) {
    const day = Math.floor((t - T0) / (24 * H));
    const p = t < T0 - H ? openPrice : prices[Math.min(Math.max(day, 0), n - 1)];
    input.push([t, 1]);
    output.push([t, t === T0 - H ? openPrice : p]);
  }
  return { order, txs, sigHistory: { signatures: sigs, truncated: false }, marks: { input: { id: 'usd-coin', series: input }, output: { id: 'out', series: output } }, quotes: null, tokens: {}, source: {} };
}
