// Exact helpers for raw (integer) token amounts.

export function toBig(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error(`unsafe integer amount: ${v}`);
    return BigInt(v);
  }
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v);
  throw new Error(`not an integer amount: ${JSON.stringify(v)}`);
}

export function sumBig(values) {
  let s = 0n;
  for (const v of values) s += toBig(v);
  return s;
}

// Decimals implied by a raw integer string and its UI decimal string, e.g. ("1612903225", "1.612903225") -> 9.
// Returns null when the two cannot describe the same amount.
export function impliedDecimals(raw, ui) {
  const r = toBig(raw);
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(ui));
  if (!m) return null;
  const frac = m[2] ?? '';
  for (let d = frac.length; d <= 18; d++) {
    const scaled = BigInt(m[1] + frac.padEnd(d, '0'));
    if (scaled === r) return d;
    // UI strings may be truncated; only exact matches are accepted.
  }
  return null;
}

export function rawToNumber(raw, decimals) {
  const r = toBig(raw);
  const neg = r < 0n;
  const s = (neg ? -r : r).toString().padStart(decimals + 1, '0');
  const n = Number(`${s.slice(0, s.length - decimals)}.${s.slice(s.length - decimals) || '0'}`);
  return neg ? -n : n;
}

export function rawToString(raw, decimals) {
  const r = toBig(raw);
  const neg = r < 0n;
  const s = (neg ? -r : r).toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}
