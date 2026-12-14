// Assembles the receipt from recorded or live inputs. Pure: the same inputs always give the same receipt.

import { impliedDecimals, rawToNumber, sumBig, toBig } from './amounts.js';
import { reconcileOrder, failedAttempts, WSOL } from './reconcile.js';
import { compareCadences, sizeEffectPct } from './compare.js';
import { seriesResolutionSec } from './marks.js';

const MARK_REASONS = {
  outside_public_window: 'CoinGecko\'s public API only serves the past 365 days, and this order is older. Set COINGECKO_API_KEY (Pro plan) on the server to price it.',
  not_listed: 'CoinGecko does not list this token by its Solana mint, so there is no mark to price against.',
  unavailable: 'CoinGecko did not answer, so the fills could not be priced.',
  key_rejected: 'CoinGecko rejected the API key set on this server, so the fills could not be priced. Check COINGECKO_API_KEY and COINGECKO_API_PLAN.',
  rate_limited: 'CoinGecko rate-limited the request, so the fills could not be priced. Try again in a minute.',
};

function decimalsOf(order) {
  const first = (order.trades ?? [])[0];
  const input = impliedDecimals(order.rawInDeposited, order.inDeposited) ?? (first && impliedDecimals(first.rawInputAmount, first.inputAmount));
  const output = (first && impliedDecimals(first.rawOutputAmount, first.outputAmount)) ?? impliedDecimals(order.rawOutReceived, order.outReceived);
  return { input: input ?? null, output: output ?? null };
}

function cadenceWord(sec) {
  return { 3600: 'hourly', 86400: 'daily', 604800: 'weekly' }[sec] ?? null;
}

// One sentence a user can paste elsewhere. Null when there is no supported comparison.
export function resultLine(receipt) {
  const c = receipt.comparison;
  if (!c?.ok) return null;
  const single = c.cadences.find((x) => x.id === 'single');
  const out = receipt.tokens?.output?.symbol;
  if (!single || !out) return null;
  const word = cadenceWord(receipt.summary.cycleFrequencySec);
  const n = receipt.summary.fillCount;
  const lead = word ? `${n} ${word} buy${n === 1 ? '' : 's'}` : `${n} recurring buy${n === 1 ? '' : 's'}`;
  const res = { 3600: 'hourly', 86400: 'daily' }[c.resolutionSec] ?? `${Math.round(c.resolutionSec / 60)}-minute`;
  const pct = Math.abs(single.vsOrderedPct).toFixed(1);
  const verdict = pct === '0.0' ? `one buy got the same ${out}` : `one buy got ${pct}% ${single.vsOrderedPct > 0 ? 'more' : 'less'} ${out}`;
  return `${lead} vs one buy: ${verdict} (prices: CoinGecko ${res})`;
}

export function orderSummary(order) {
  const trades = order.trades ?? [];
  const fills = trades.filter((t) => t.action === 'Fill');
  const times = fills.map((t) => Date.parse(t.confirmedAt)).sort((a, b) => a - b);
  const remaining = toBig(order.rawInDeposited) - toBig(order.rawInWithdrawn ?? '0') - toBig(order.rawInUsed);
  return {
    orderKey: order.orderKey,
    wallet: order.userPubkey,
    inputMint: order.inputMint,
    outputMint: order.outputMint,
    inDeposited: order.inDeposited,
    inUsed: order.inUsed,
    inWithdrawn: order.inWithdrawn,
    outReceived: order.outReceived,
    inAmountPerCycle: order.inAmountPerCycle,
    cycleFrequencySec: Number(order.cycleFrequency),
    fillCount: fills.length,
    createdAt: order.createdAt,
    firstFillAt: times.length ? new Date(times[0]).toISOString() : null,
    lastFillAt: times.length ? new Date(times[times.length - 1]).toISOString() : null,
    closedByWallet: Boolean(order.userClosed),
    spentWholeBudget: remaining === 0n && toBig(order.rawInWithdrawn ?? '0') === 0n,
    openTx: order.openTx,
    closeTx: order.closeTx ?? null,
  };
}

// inputs: { order, txs, sigHistory, marks: { input, output }, quotes, tokens, source }
//   marks.input / marks.output: { id, series } or { error }
//   quotes: { takenAt, base, sizes: { single, every_2, ... } } with Jupiter quote { inAmount, outAmount }, or null
export function buildReceipt(inputs) {
  const { order, txs, sigHistory = null, marks = {}, quotes = null, tokens = {}, source = {} } = inputs;
  const summary = orderSummary(order);
  const dec = decimalsOf(order);
  const recon = reconcileOrder(order, txs);
  const failed = failedAttempts(order, sigHistory, txs);

  const fills = [...recon.fills].sort((a, b) => Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt));
  const feeMints = new Set(fills.map((f) => f.feeMint));
  const feeInOutput = feeMints.size === 1 && feeMints.has(order.outputMint);
  const feeRaw = sumBig(fills.map((f) => f.rawFeeAmount));
  const outRaw = sumBig(fills.map((f) => f.rawOutputAmount));
  const feeRate = feeInOutput && outRaw + feeRaw > 0n ? Number(feeRaw) / Number(outRaw + feeRaw) : null;

  const keeperFillLamports = sumBig(fills.filter((f) => f.tx && f.tx.payer !== order.userPubkey).map((f) => String(f.tx.fee)));
  const walletFillLamports = sumBig(fills.filter((f) => f.tx && f.tx.payer === order.userPubkey).map((f) => String(f.tx.fee)));
  const walletCloseLamports = recon.close?.paidByUser && !fills.some((f) => f.txId === order.closeTx) ? toBig(recon.close.feeLamports) : 0n;
  const walletNetwork = (recon.open ? toBig(recon.open.feeLamports) : 0n) + walletFillLamports + walletCloseLamports
    + (failed.status === 'checked' ? toBig(failed.walletPaidLamports) : 0n);

  const costs = {
    jupiterFee: { raw: feeRaw.toString(), mint: feeInOutput ? order.outputMint : [...feeMints].join(','), amount: feeInOutput && dec.output !== null ? rawToNumber(feeRaw, dec.output) : null, rate: feeRate },
    wallet: {
      openFeeLamports: recon.open?.feeLamports ?? null,
      fillFeeLamports: walletFillLamports.toString(),
      closeFeeLamports: walletCloseLamports.toString(),
      failedFeeLamports: failed.status === 'checked' ? failed.walletPaidLamports : null,
      totalLamports: recon.open ? walletNetwork.toString() : null,
      rentDepositLamports: recon.open?.rentLamports ?? null,
      rentReturnedLamports: recon.close?.rentReturnedLamports ?? null,
    },
    keeper: {
      fillFeeLamports: keeperFillLamports.toString(),
      failedFeeLamports: failed.status === 'checked' ? failed.keeperPaidLamports : null,
    },
  };

  let comparison;
  const markError = marks.input?.error ?? marks.output?.error ?? (!marks.input?.series || !marks.output?.series ? 'unavailable' : null);
  if (recon.status !== 'reconciled') {
    comparison = { ok: false, reason: 'unreconciled', message: 'The order history does not reconcile with Solana, so no price or cadence comparison is shown.' };
  } else if (dec.input === null || dec.output === null || feeRate === null) {
    comparison = { ok: false, reason: 'amounts', message: 'Token amounts or the fee could not be read exactly, so no comparison is shown.' };
  } else if (markError) {
    comparison = { ok: false, reason: 'marks', detail: markError, message: MARK_REASONS[markError] ?? MARK_REASONS.unavailable };
  } else {
    const c = compareCadences({
      fills: fills.map((f) => ({
        tMs: f.tx.blockTime * 1000,
        input: rawToNumber(f.rawInputAmount, dec.input),
        outputNet: rawToNumber(f.rawOutputAmount, dec.output),
        fee: rawToNumber(f.rawFeeAmount, dec.output),
      })),
      openTMs: recon.open.blockTime * 1000,
      feeRate,
      inputSeries: marks.input.series,
      outputSeries: marks.output.series,
    });
    if (!c.ok) {
      comparison = { ok: false, reason: 'marks', detail: c.detail ?? c.reason,
        message: 'CoinGecko has no mark close enough to at least one fill, so no comparison is shown. Marks are never extrapolated.' };
    } else {
      const resolutionSec = Math.max(seriesResolutionSec(marks.input.series), seriesResolutionSec(marks.output.series));
      for (const row of c.cadences) {
        row.intervalSec = row.k ? row.k * summary.cycleFrequencySec : row.id === 'as_ordered' ? summary.cycleFrequencySec : null;
        const q = quotes?.sizes?.[row.id];
        row.sizeEffectPct = row.id === 'as_ordered' ? 0 : q && quotes.base ? sizeEffectPct(quotes.base, q) : null;
        row.diffUsd = row.diffOut * c.endMark.outputUsd;
        row.diffInput = row.diffOut / c.endMark.ratio;
      }
      comparison = { ...c, resolutionSec, quotesTakenAt: quotes?.takenAt ?? null };
    }
  }

  const perFill = comparison.ok ? comparison.perFill : [];
  const stubs = fills.map((f, i) => ({
    txId: f.txId,
    time: f.tx ? new Date(f.tx.blockTime * 1000).toISOString() : f.confirmedAt,
    input: f.inputAmount,
    output: f.outputAmount,
    fee: f.feeAmount,
    keeper: f.keeper,
    networkFeeLamports: f.tx ? String(f.tx.fee) : null,
    paidBy: f.tx ? (f.tx.payer === order.userPubkey ? 'wallet' : 'keeper') : null,
    problems: f.problems,
    vsMarkBps: perFill[i]?.vsMarkBps ?? null,
    insideBand: perFill[i]?.insideBand ?? null,
    markRatio: perFill[i]?.markRatio ?? null,
  }));
  if (comparison.ok) delete comparison.perFill;

  const receipt = {
    state: recon.status === 'reconciled' ? (comparison.ok ? 'receipt' : 'partial') : 'refused',
    summary,
    decimals: dec,
    tokens,
    source,
    reconciliation: { status: recon.status, checks: recon.checks, reasons: recon.reasons },
    failed,
    costs,
    comparison,
    marks: {
      input: marks.input ? { id: marks.input.id ?? null, points: marks.input.series?.length ?? 0, error: marks.input.error ?? null } : null,
      output: marks.output ? { id: marks.output.id ?? null, points: marks.output.series?.length ?? 0, error: marks.output.error ?? null } : null,
    },
    stubs,
    open: recon.open,
    close: recon.close,
    wsolInput: order.inputMint === WSOL,
  };  receipt.resultLine = resultLine(receipt);
  return receipt;
}
