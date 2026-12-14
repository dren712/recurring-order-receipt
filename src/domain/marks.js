// CoinGecko marks: a series of [unixMs, usdPrice] points. Nothing here fetches.

export function seriesResolutionSec(series) {
  if (!series || series.length < 2) return null;
  const gaps = [];
  for (let i = 1; i < series.length; i++) gaps.push((series[i][0] - series[i - 1][0]) / 1000);
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

// Price at time tMs, interpolated between the two points that bracket it.
// Refuses (returns { ok:false, reason }) rather than extrapolating or bridging a hole in the series.
export function markAt(series, tMs, { maxGapFactor = 2.5 } = {}) {
  if (!series || series.length < 2) return { ok: false, reason: 'no_series' };
  const res = seriesResolutionSec(series);
  if (tMs < series[0][0] || tMs > series[series.length - 1][0]) return { ok: false, reason: 'outside_series' };
  let lo = 0;
  let hi = series.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (series[mid][0] <= tMs) lo = mid;
    else hi = mid;
  }
  const [t0, p0] = series[lo];
  const [t1, p1] = series[hi];
  if (!(p0 > 0) || !(p1 > 0)) return { ok: false, reason: 'bad_price' };
  const gapSec = (t1 - t0) / 1000;
  if (gapSec > res * maxGapFactor) return { ok: false, reason: 'gap_in_series', gapSec };
  const w = t1 === t0 ? 0 : (tMs - t0) / (t1 - t0);
  return {
    ok: true,
    price: p0 + (p1 - p0) * w,
    low: Math.min(p0, p1),
    high: Math.max(p0, p1),
    gapSec,
    before: [t0, p0],
    after: [t1, p1],
  };
}

// Output tokens per one input token at tMs, with the band implied by the bracketing points of both legs.
export function ratioAt(inputSeries, outputSeries, tMs, opts) {
  const a = markAt(inputSeries, tMs, opts);
  if (!a.ok) return { ok: false, reason: `input_${a.reason}` };
  const b = markAt(outputSeries, tMs, opts);
  if (!b.ok) return { ok: false, reason: `output_${b.reason}` };
  return {
    ok: true,
    ratio: a.price / b.price,
    low: a.low / b.high,
    high: a.high / b.low,
    inputUsd: a.price,
    outputUsd: b.price,
    gapSec: Math.max(a.gapSec, b.gapSec),
  };
}
