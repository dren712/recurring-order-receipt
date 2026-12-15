// Local web server: static UI, recorded sample receipts, and a read-only live reader. No wallet connection, no signing.

import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { buildReceipt, orderSummary } from './domain/receipt.js';
import { getRecurringOrders } from './adapters/jupiter.js';
import { isValidAddress } from './adapters/solana.js';
import { knownToken } from './adapters/coingecko.js';
import { coingeckoConfig } from './adapters/coingecko.js';
import { gatherInputs, gatherMarks, TooLargeError, ReadError } from './pipeline.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const envFile = join(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const PORT = Number(process.env.PORT || 4173);
const MAX_LIVE_FILLS = Number(process.env.MAX_LIVE_FILLS || 1000);
const sampleDir = join(root, 'data', 'sample');
const publicDir = join(root, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };

const samples = new Map();
let defaultKey = null;
async function loadSamples() {
  if (!existsSync(sampleDir)) return;
  try { defaultKey = JSON.parse(await readFile(join(sampleDir, 'index.json'), 'utf8')).orders[0]; } catch { /* first loaded sample is used */ }
  for (const f of await readdir(sampleDir)) {
    if (!f.endsWith('.json') || f === 'index.json') continue;
    const inputs = JSON.parse(await readFile(join(sampleDir, f), 'utf8'));
    samples.set(inputs.order.orderKey, inputs);
  }
}

// A deliberately broken copy of a recorded order, so the refusal can be seen. Never mixed into the recorded list.
const FIXTURE_NOTE = 'Test fixture, not a real result: this is the recorded order above with one fill\'s Solana transaction deliberately withheld, to show what happens when history cannot be reconciled.';
function refusedFixture() {
  const base = samples.get(defaultKey) ?? [...samples.values()][0];
  if (!base) return null;
  const inputs = structuredClone(base);
  const fill = inputs.order.trades.filter((t) => t.action === 'Fill')[2] ?? inputs.order.trades[0];
  inputs.txs[fill.txId] = null;
  return inputs;
}

// A recorded order older than the public 365-day window has no marks saved with it. When this server has a
// CoinGecko key, its marks are read live and the receipt says so. The recorded fills and transactions are untouched.
const keyedMarks = new Map();
export async function withKeyedMarks(inputs) {
  const outside = ['input', 'output'].some((k) => inputs.marks?.[k]?.error === 'outside_public_window');
  if (!outside || !coingeckoConfig().keyed) return inputs;
  const key = inputs.order.orderKey;
  if (!keyedMarks.has(key)) {
    const { marks } = await gatherMarks(inputs.order, inputs.txs);
    const got = { marks, marksReadAt: new Date().toISOString() };
    if (marks.input.error || marks.output.error) return { ...inputs, marks, source: { ...inputs.source, marksReadAt: got.marksReadAt } };
    keyedMarks.set(key, got);
  }
  const { marks, marksReadAt } = keyedMarks.get(key);
  return { ...inputs, marks, source: { ...inputs.source, marksReadAt } };
}

const attr = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function shareMeta(req) {
  const base = samples.get(defaultKey);
  const line = base ? buildReceipt(base).resultLine : null;
  const scheme = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  const origin = (process.env.PUBLIC_URL || `${scheme}://${req.headers.host}`).replace(/\/$/, '');
  const title = 'Recurring Order Receipt';
  const desc = line ?? 'A receipt for a completed Jupiter Recurring order: real fills checked on Solana, priced against CoinGecko marks.';
  return [
    ['property', 'og:type', 'website'], ['property', 'og:title', title], ['property', 'og:description', desc], ['property', 'og:url', origin + '/'],
    ['property', 'og:image', origin + '/brand/og.png'], ['property', 'og:image:width', '1200'], ['property', 'og:image:height', '630'],
    ['property', 'og:image:alt', `${title}. ${desc}`],
    ['name', 'twitter:card', 'summary_large_image'], ['name', 'twitter:title', title], ['name', 'twitter:description', desc], ['name', 'twitter:image', origin + '/brand/og.png'],
  ].map(([k, n, v]) => `<meta ${k}="${n}" content="${attr(v)}">`).join('\n');
}

function listEntry(order, extra = {}) {
  const s = orderSummary(order);
  return { ...s, ...extra };
}

const jobs = new Map();
const orderCache = new Map(); // wallet -> { at, orders }

async function ordersFor(wallet) {
  const hit = orderCache.get(wallet);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.orders;
  const orders = [...await getRecurringOrders(wallet, 'history')];
  let active = [];
  try { active = await getRecurringOrders(wallet, 'active'); } catch { /* history alone is enough */ }
  const out = { history: orders, active };
  orderCache.set(wallet, { at: Date.now(), orders: out });
  return out;
}

function send(res, status, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(data);
}

const liveResult = (inputs) => ({ dataState: 'live', receipt: buildReceipt(inputs) });
const liveFailure = (e) => e instanceof TooLargeError || e instanceof ReadError
  ? e.message : 'The live read failed before the order could be checked. Nothing is shown rather than guessed.';

async function api(req, res, url, inlineLiveReads) {
  const p = url.pathname;
  if (p === '/api/samples') {
    const list = [...samples.values()].map((i) => {
      const r = buildReceipt(i);
      const single = r.comparison.ok ? r.comparison.cadences.find(x => x.id === 'single') : null;
      return listEntry(i.order, { tokens: i.tokens, recordedAt: i.source.recordedAt, state: r.state, oneBuyPct: single?.vsOrderedPct ?? null, failedCount: r.failed.status === 'checked' ? r.failed.attempts.length : null });
    });
    const fx = refusedFixture();
    return send(res, 200, { samples: list, defaultKey, fixture: fx ? listEntry(fx.order, { tokens: fx.tokens }) : null, coingeckoPlan: coingeckoConfig().plan, maxLiveFills: MAX_LIVE_FILLS });
  }
  if (p === '/api/fixture/refused') {
    const fx = refusedFixture();
    if (!fx) return send(res, 404, { error: 'No recorded order is bundled to build the fixture from.' });
    return send(res, 200, { dataState: 'fixture', fixtureNote: FIXTURE_NOTE, receipt: buildReceipt(fx) });
  }
  if (p.startsWith('/api/sample/')) {
    const inputs = samples.get(p.slice('/api/sample/'.length));
    if (!inputs) return send(res, 404, { error: 'No recorded order with that key.' });
    return send(res, 200, { dataState: 'recorded', receipt: buildReceipt(await withKeyedMarks(inputs)) });
  }
  if (p === '/api/orders') {
    const wallet = url.searchParams.get('wallet')?.trim();
    if (!isValidAddress(wallet)) return send(res, 400, { error: 'That is not a Solana wallet address. Paste the public address, 32 to 44 characters.' });
    try {
      const { history, active } = await ordersFor(wallet);
      return send(res, 200, { wallet, history: history.map((o) => listEntry(o, { tokens: { input: knownToken(o.inputMint), output: knownToken(o.outputMint) } })), activeCount: active.length, maxLiveFills: MAX_LIVE_FILLS });
    } catch {
      return send(res, 502, { error: 'Jupiter\'s Recurring API did not answer, so this wallet\'s orders could not be read. Nothing is shown rather than guessed. Try again shortly.' });
    }
  }
  if (p === '/api/receipt' && req.method === 'POST') {
    const wallet = url.searchParams.get('wallet')?.trim();
    const key = url.searchParams.get('order')?.trim();
    if (!isValidAddress(wallet) || !isValidAddress(key)) return send(res, 400, { error: 'Wallet or order key is not a valid address.' });
    let order;
    try { order = (await ordersFor(wallet)).history.find((o) => o.orderKey === key); } catch { return send(res, 502, { error: 'Jupiter\'s Recurring API did not answer.' }); }
    if (!order) return send(res, 404, { error: 'Jupiter does not list that completed order for this wallet.' });
    if (inlineLiveReads) {
      try { return send(res, 200, liveResult(await gatherInputs(order, { maxFills: MAX_LIVE_FILLS }))); }
      catch (e) { return send(res, e instanceof TooLargeError ? 422 : 502, { error: liveFailure(e) }); }
    }
    if ([...jobs.values()].filter((j) => j.status === 'running').length >= 2) return send(res, 429, { error: 'Two live reads are already running on this server. Wait for one to finish.' });
    const id = randomUUID();
    const job = { status: 'running', progress: { stage: 'history', done: 0, total: 1 }, startedAt: Date.now() };
    jobs.set(id, job);
    gatherInputs(order, { maxFills: MAX_LIVE_FILLS, onProgress: (pr) => { job.progress = pr; } })
      .then((inputs) => { job.status = 'done'; job.result = liveResult(inputs); })
      .catch((e) => { job.status = 'failed'; job.error = liveFailure(e); })
      .finally(() => setTimeout(() => jobs.delete(id), 10 * 60_000).unref());
    return send(res, 202, { job: id });
  }
  if (p.startsWith('/api/job/')) {
    const job = jobs.get(p.slice('/api/job/'.length));
    if (!job) return send(res, 404, { error: 'That read has expired. Start it again.' });
    return send(res, 200, { status: job.status, progress: job.progress, error: job.error, result: job.result });
  }
  return send(res, 404, { error: 'Not found' });
}

export async function handleRequest(req, res, { inlineLiveReads = false } = {}) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url, inlineLiveReads);
    const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = join(publicDir, rel);
    if (!file.startsWith(publicDir) || !existsSync(file)) return send(res, 404, 'Not found', 'text/plain');
    if (rel === '/index.html') return send(res, 200, (await readFile(file, 'utf8')).replace('<!--share-meta-->', shareMeta(req)), TYPES['.html']);
    return send(res, 200, await readFile(file), TYPES[extname(file)] ?? 'application/octet-stream');
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong on the server.' });
  }
}

const server = createServer(handleRequest);
await loadSamples();
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  server.listen(PORT, () => console.log(`Recurring Order Receipt: http://localhost:${PORT}  (${samples.size} recorded orders)`));
}
export { server };
