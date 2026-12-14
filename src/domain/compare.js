// The same budget on other cadences, replayed at CoinGecko marks. Simulation only; nothing here is a fill.

import { ratioAt } from './marks.js';

// Which consolidations to show: merge every k consecutive suborders, keeping at least two buys.
export function groupSizes(n) {
  return [2, 4, 8].filter((k) => n >= 2 * k);
}

// fills: [{ tMs, input, outputNet, fee }] in UI units, oldest first.
// feeRate: Jupiter's fee as a fraction of gross output, applied identically to every cadence.
// Returns { ok:false, reason, detail } when any needed mark is missing.
export function compareCadences({ fills, openTMs, feeRate, inputSeries, outputSeries, markOpts }) {
  if (!fills.length) return { ok: false, reason: 'no_fills' };
  if (!(feeRate >= 0 && feeRate < 1)) return { ok: false, reason: 'bad_fee_rate' };
  const budget = fills.reduce((s, f) => s + f.input, 0);
  const keep = 1 - feeRate;

  const marks = [];
  for (const f of fills) {
    const m = ratioAt(inputSeries, outputSeries, f.tMs, markOpts);
    if (!m.ok) return { ok: false, reason: 'mark_missing', detail: m.reason, tMs: f.tMs };
    marks.push(m);
  }
  const openMark = ratioAt(inputSeries, outputSeries, openTMs, markOpts);
  if (!openMark.ok) return { ok: false, reason: 'mark_missing', detail: openMark.reason, tMs: openTMs };

  // Fill quality: what was actually delivered before the fee, against the marks at the same moments.
  const grossActual = fills.reduce((s, f) => s + f.outputNet + f.fee, 0);
  const grossAtMark = fills.reduce((s, f, i) => s + f.input * marks[i].ratio, 0);
  const grossLow = fills.reduce((s, f, i) => s + f.input * marks[i].low, 0);
  const grossHigh = fills.reduce((s, f, i) => s + f.input * marks[i].high, 0);
  const perFill = fills.map((f, i) => ({
    tMs: f.tMs,
    markRatio: marks[i].ratio,
    markLow: marks[i].low,
    markHigh: marks[i].high,
    fillRatio: (f.outputNet + f.fee) / f.input,
    vsMarkBps: ((f.outputNet + f.fee) / f.input / marks[i].ratio - 1) * 1e4,
    insideBand: (f.outputNet + f.fee) / f.input >= marks[i].low && (f.outputNet + f.fee) / f.input <= marks[i].high,
    inputUsd: marks[i].inputUsd,
    outputUsd: marks[i].outputUsd,
  }));

  const actualNet = fills.reduce((s, f) => s + f.outputNet, 0);
  const asOrdered = grossAtMark * keep;
  const row = (id, buys, out) => ({ id, buys, out, vsOrderedPct: (out / asOrdered - 1) * 100, diffOut: out - asOrdered });

  const cadences = [row('as_ordered', fills.length, asOrdered), row('single', 1, budget * openMark.ratio * keep)];
  for (const k of groupSizes(fills.length)) {
    let out = 0;
    let buys = 0;
    for (let i = 0; i < fills.length; i += k) {
      const group = fills.slice(i, i + k);
      // The merged buy happens at the first date of its group: never later than the money was actually committed.
      out += group.reduce((s, f) => s + f.input, 0) * marks[i].ratio * keep;
      buys++;
    }
    cadences.push({ ...row(`every_${k}`, buys, out), k });
  }

  const last = marks[marks.length - 1];
  return {
    ok: true,
    budget,
    actualNet,
    fillQuality: {
      grossActual,
      grossAtMark,
      bandLow: grossLow,
      bandHigh: grossHigh,
      vsMarkBps: (grossActual / grossAtMark - 1) * 1e4,
      insideBand: grossActual >= grossLow && grossActual <= grossHigh,
      diffOut: grossActual - grossAtMark,
    },
    perFill,
    cadences,
    openMark,
    endMark: { tMs: fills[fills.length - 1].tMs, inputUsd: last.inputUsd, outputUsd: last.outputUsd, ratio: last.ratio },
  };
}

// Indicative size effect from two Jupiter quotes taken now: the rate at a larger size against the rate at the suborder size.
export function sizeEffectPct(small, large) {
  const a = Number(small.outAmount) / Number(small.inAmount);
  const b = Number(large.outAmount) / Number(large.inAmount);
  if (!(a > 0) || !(b > 0)) return null;
  return (b / a - 1) * 100;
}
