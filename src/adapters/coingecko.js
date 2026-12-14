// CoinGecko API. Works without a key on the public endpoints; an optional key is read on the server only.

import { getJson } from './http.js';

const KNOWN = {
  So11111111111111111111111111111111111111112: { id: 'solana', symbol: 'SOL', name: 'Solana' },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { id: 'usd-coin', symbol: 'USDC', name: 'USDC' },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { id: 'tether', symbol: 'USDT', name: 'Tether' },
};

// Which host and header to use. With a key the Pro host is the default; set COINGECKO_API_PLAN=demo for a Demo key.
export function coingeckoConfig(env = process.env) {
  const key = env.COINGECKO_API_KEY?.trim();
  if (!key) return { keyed: false, plan: 'public', base: 'https://api.coingecko.com/api/v3', headers: {}, interval: 2600 };
  if ((env.COINGECKO_API_PLAN || 'pro').toLowerCase() === 'demo') return { keyed: true, plan: 'demo', base: 'https://api.coingecko.com/api/v3', headers: { 'x-cg-demo-api-key': key }, interval: 2100 };
  return { keyed: true, plan: 'pro', base: 'https://pro-api.coingecko.com/api/v3', headers: { 'x-cg-pro-api-key': key }, interval: 300 };
}

export const knownToken = (mint) => (KNOWN[mint] ? { symbol: KNOWN[mint].symbol } : { symbol: null });

const cache = new Map();
export const clearCache = () => cache.clear();

async function call(path) {
  const { base, headers, interval } = coingeckoConfig();
  const cacheKey = base + path;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  let out;
  try {
    const { status, json } = await getJson(base + path, { headers, minIntervalMs: Number(process.env.COINGECKO_INTERVAL_MS ?? interval), retries: Number(process.env.COINGECKO_RETRIES ?? 3), host: 'coingecko' });
    if (status === 200) out = { ok: true, json };
    else if (json?.error?.status?.error_code === 10012 || json?.status?.error_code === 10012) out = { ok: false, error: 'outside_public_window' };
    else if (status === 404) out = { ok: false, error: 'not_listed' };
    else if (status === 401 || status === 403) out = { ok: false, error: 'key_rejected' };
    else out = { ok: false, error: 'unavailable' };
  } catch (e) {
    out = { ok: false, error: e?.status === 429 ? 'rate_limited' : 'unavailable' };
  }
  if (out.ok || out.error === 'not_listed' || out.error === 'outside_public_window') cache.set(cacheKey, out);
  return out;
}

export async function resolveToken(mint) {
  if (KNOWN[mint]) return { ok: true, ...KNOWN[mint] };
  const r = await call(`/coins/solana/contract/${mint}`);
  if (!r.ok) return r;
  return { ok: true, id: r.json.id, symbol: String(r.json.symbol ?? '').toUpperCase(), name: r.json.name };
}

// USD marks for [fromSec, toSec]. Windows are capped at 80 days so CoinGecko answers at hourly rather than daily granularity.
export async function marksRange(id, fromSec, toSec) {
  const CHUNK = 80 * 86400;
  const series = [];
  for (let a = fromSec; a < toSec; a += CHUNK) {
    const b = Math.min(a + CHUNK, toSec);
    const r = await call(`/coins/${id}/market_chart/range?vs_currency=usd&from=${Math.floor(a)}&to=${Math.ceil(b)}`);
    if (!r.ok) return { id, error: r.error };
    for (const p of r.json.prices ?? []) if (!series.length || p[0] > series[series.length - 1][0]) series.push(p);
  }
  if (series.length < 2) return { id, error: 'unavailable' };
  return { id, series };
}
