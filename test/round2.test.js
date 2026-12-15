// CoinGecko key handling (mocked responses only, never the live Pro API), large orders, the share line and the refused fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { coingeckoConfig, marksRange, clearCache } from '../src/adapters/coingecko.js';
import { gatherInputs, TooLargeError, ReadError } from '../src/pipeline.js';
import { buildReceipt, resultLine } from '../src/domain/receipt.js';
import { makeInputs } from './fixture.js';
import dispatch from '../api/dispatch.js';

process.env.COINGECKO_INTERVAL_MS = '0';
process.env.COINGECKO_RETRIES = '0';
process.env.SOLANA_RPC_INTERVAL_MS = '0';
const realFetch = globalThis.fetch;
const sample = (key) => JSON.parse(readFileSync(new URL(`../data/sample/${key}.json`, import.meta.url), 'utf8'));
const DEFAULT = 'iuazGA1UjAQoLd6yrNPBfgy6AN1QeDJsjBy4TLcccbU';
const OLD = 'EWmgTZoNddKus2fvGCkNfqoko5mSCbNQ54emZ8f3noDm';

test('hosted recorded cases expose opposite one-buy comparisons', async () => {
  const server = createServer(dispatch);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { samples, defaultKey } = await (await fetch(`http://127.0.0.1:${server.address().port}/api/dispatch?__pathname=api/samples`)).json();
    assert.equal(samples.find(x => x.orderKey === defaultKey).oneBuyPct.toFixed(1), '26.2');
    assert.equal(samples.find(x => x.oneBuyPct < 0).oneBuyPct.toFixed(1), '-2.8');
  } finally { server.close(); }
});

test('hosted entry handles live-read refusals within the initiating request', async () => {
  const { order } = sample(DEFAULT);
  globalThis.fetch = async (url) => {
    const q = new URL(url).searchParams;
    assert.equal(q.get('user'), order.userPubkey);
    const time = q.get('orderStatus') === 'history'
      ? [{ ...order, trades: Array(1001).fill({ action: 'Fill' }) }] : [];
    return Response.json({ time });
  };
  const server = createServer(dispatch);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/dispatch?__pathname=api/receipt&wallet=${order.userPubkey}&order=${order.orderKey}`, { method: 'POST' });
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /1001 fills/);
  } finally { server.close(); globalThis.fetch = realFetch; }
});

function withEnv(vars, fn) {
  const before = {};
  for (const k of Object.keys(vars)) { before[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  const restore = () => { for (const k of Object.keys(before)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; } };
  return Promise.resolve().then(fn).finally(restore);
}

// A stand-in CoinGecko: hourly prices for any range, or a fixed error.
function mockCoinGecko({ status = 200, body, price = () => 1 } = {}) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (!u.host.endsWith('coingecko.com')) return realFetch(url, opts);
    calls.push({ host: u.host, path: u.pathname, headers: opts.headers ?? {}, from: Number(u.searchParams.get('from')), to: Number(u.searchParams.get('to')) });
    let json = body;
    if (status === 200 && !body) {
      const prices = [];
      const id = u.pathname.split('/')[4];
      for (let t = Math.floor(Number(u.searchParams.get('from')) / 3600) * 3600; t <= Number(u.searchParams.get('to')) + 3600; t += 3600) prices.push([t * 1000, price(id, t)]);
      json = { prices };
    }
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  };
  return { calls, restore: () => { globalThis.fetch = realFetch; clearCache(); } };
}

test('CoinGecko host and header follow the key and plan', () => {
  assert.deepEqual(coingeckoConfig({}), { keyed: false, plan: 'public', base: 'https://api.coingecko.com/api/v3', headers: {}, interval: 2600 });
  const pro = coingeckoConfig({ COINGECKO_API_KEY: 'k' });
  assert.equal(pro.base, 'https://pro-api.coingecko.com/api/v3');
  assert.deepEqual(pro.headers, { 'x-cg-pro-api-key': 'k' });
  assert.deepEqual(coingeckoConfig({ COINGECKO_API_KEY: 'k', COINGECKO_API_PLAN: 'pro' }).headers, { 'x-cg-pro-api-key': 'k' });
  const demo = coingeckoConfig({ COINGECKO_API_KEY: 'k', COINGECKO_API_PLAN: 'demo' });
  assert.equal(demo.base, 'https://api.coingecko.com/api/v3');
  assert.deepEqual(demo.headers, { 'x-cg-demo-api-key': 'k' });
  assert.equal(coingeckoConfig({ COINGECKO_API_KEY: '  ' }).keyed, false);
});

test('with a key, requests go to the Pro host with the Pro header (mocked)', async () => {
  const m = mockCoinGecko();
  try {
    await withEnv({ COINGECKO_API_KEY: 'test-key', COINGECKO_API_PLAN: undefined }, async () => {
      const r = await marksRange('solana', 1_700_000_000, 1_700_000_000 + 200 * 86400);
      assert.ok(r.series.length > 200 * 24);
      assert.ok(m.calls.length >= 3, 'long ranges are fetched in chunks');
      for (const c of m.calls) {
        assert.equal(c.host, 'pro-api.coingecko.com');
        assert.equal(c.path, '/api/v3/coins/solana/market_chart/range');
        assert.equal(c.headers['x-cg-pro-api-key'], 'test-key');
        assert.ok(c.to - c.from <= 80 * 86400, 'each chunk stays inside the hourly-resolution window');
      }
      for (let i = 1; i < r.series.length; i++) assert.ok(r.series[i][0] > r.series[i - 1][0]);
    });
  } finally { m.restore(); }
});

test('without a key, no key header is sent and the 365-day refusal is passed on (mocked)', async () => {
  const m = mockCoinGecko({ status: 401, body: { error: { status: { error_code: 10012, error_message: 'exceeds the allowed time range' } } } });
  try {
    await withEnv({ COINGECKO_API_KEY: undefined }, async () => {
      const r = await marksRange('solana', 1_600_000_000, 1_600_000_000 + 86400);
      assert.equal(r.error, 'outside_public_window');
      assert.equal(m.calls[0].host, 'api.coingecko.com');
      assert.deepEqual(m.calls[0].headers, {});
    });
  } finally { m.restore(); }
});

test('a rejected key is reported as such, not as missing prices (mocked)', async () => {
  const m = mockCoinGecko({ status: 401, body: { status: { error_code: 10002, error_message: 'API Key Missing' } } });
  try {
    await withEnv({ COINGECKO_API_KEY: 'bad' }, async () => {
      const r = await marksRange('solana', 1_600_000_000, 1_600_000_000 + 86400);
      assert.equal(r.error, 'key_rejected');
      const old = sample(OLD);
      const receipt = buildReceipt({ ...old, marks: { input: r, output: r } });
      assert.equal(receipt.state, 'partial');
      assert.match(receipt.comparison.message, /rejected the API key/);
    });
  } finally { m.restore(); }
});

test('an order older than 365 days gets its price comparison once a key is set (mocked)', async () => {
  const { withKeyedMarks } = await import('../src/server.js');
  const old = sample(OLD);
  const before = buildReceipt(old);
  assert.equal(before.state, 'partial');
  assert.equal(before.comparison.ok, false);
  assert.equal(before.resultLine, null);
  assert.equal(await withEnv({ COINGECKO_API_KEY: undefined }, () => withKeyedMarks(old)), old, 'nothing changes without a key');

  // SOL falls steadily in USD, so USDC buys more SOL later: the single early buy must lose.
  const t0 = Date.parse(old.order.createdAt) / 1000;
  const m = mockCoinGecko({ price: (id, t) => (id === 'solana' ? 200 - (t - t0) / 86400 : 1) });
  try {
    await withEnv({ COINGECKO_API_KEY: 'test-key' }, async () => {
      const inputs = await withKeyedMarks(old);
      assert.ok(m.calls.every((c) => c.host === 'pro-api.coingecko.com' && c.headers['x-cg-pro-api-key'] === 'test-key'));
      assert.ok(inputs.source.marksReadAt);
      assert.deepEqual(inputs.txs, old.txs, 'recorded transactions are untouched');
      const after = buildReceipt(inputs);
      assert.equal(after.state, 'receipt');
      assert.equal(after.comparison.resolutionSec, 3600);
      assert.ok(after.comparison.cadences.find((c) => c.id === 'single').vsOrderedPct < 0);
      assert.match(after.resultLine, /one buy got \d+\.\d% less SOL \(prices: CoinGecko hourly\)$/);
      assert.deepEqual(after.reconciliation, before.reconciliation);
      assert.deepEqual(after.costs, before.costs);
    });
  } finally { m.restore(); }
});

test('result line is built from the receipt, and absent when there is no comparison', () => {
  const r = buildReceipt(sample(DEFAULT));
  assert.equal(r.resultLine, '31 daily buys vs one buy: one buy got 26.2% more ORE (prices: CoinGecko hourly)');
  const single = r.comparison.cadences.find((c) => c.id === 'single');
  assert.equal(Math.abs(single.vsOrderedPct).toFixed(1), '26.2');
  assert.equal(resultLine({ ...r, comparison: { ok: false } }), null);
  const refused = buildReceipt({ ...sample(DEFAULT), txs: {} });
  assert.equal(refused.state, 'refused');
  assert.equal(refused.resultLine, null);
  const flat = buildReceipt(makeInputs({ prices: [10, 10, 10, 10] }));
  if (flat.resultLine) assert.match(flat.resultLine, /one buy got the same/);
});

test('large orders: every fill is read past the old 120 limit, or the read is refused with a reason', async () => {
  const big = makeInputs({ prices: Array(300).fill(10) });
  const calls = [];
  const getTx = async (sig) => { calls.push(sig); return big.txs[sig]; };
  const getHistory = async () => big.sigHistory;
  const m = mockCoinGecko();
  try {
    const inputs = await withEnv({ COINGECKO_API_KEY: 'test-key' }, () => gatherInputs(big.order, { maxFills: 1000, withQuotes: false, getTx, getHistory }));
    const fills = big.order.trades.filter((t) => t.action === 'Fill');
    assert.equal(fills.length, 300);
    for (const f of fills) assert.ok(inputs.txs[f.txId], 'every fill transaction was read');
    assert.equal(new Set(calls).size, calls.length, 'no transaction is read twice');
    assert.equal(buildReceipt({ ...inputs, marks: big.marks }).reconciliation.status, 'reconciled');

    await assert.rejects(gatherInputs(big.order, { maxFills: 120, getTx, getHistory }), (e) => e instanceof TooLargeError && /300 fills/.test(e.message) && /at most 120/.test(e.message));

    // One transaction fails once: it is retried and the read completes.
    let failedOnce = false;
    const flaky = async (sig) => { if (sig === fills[150].txId && !failedOnce) { failedOnce = true; throw new Error('429'); } return big.txs[sig]; };
    const ok = await withEnv({ COINGECKO_API_KEY: 'test-key' }, () => gatherInputs(big.order, { withQuotes: false, getTx: flaky, getHistory }));
    assert.ok(ok.txs[fills[150].txId]);

    // One transaction never arrives: no partial receipt.
    const dead = async (sig) => { if (sig === fills[150].txId) throw new Error('429'); return big.txs[sig]; };
    await assert.rejects(gatherInputs(big.order, { withQuotes: false, getTx: dead, getHistory }), (e) => e instanceof ReadError && /could not serve 1 of/.test(e.message));
  } finally { m.restore(); }
});

test('server: refused fixture, share meta and og image', async () => {
  const { server } = await import('../src/server.js');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const fx = await (await fetch(`${base}/api/fixture/refused`)).json();
    assert.equal(fx.dataState, 'fixture');
    assert.match(fx.fixtureNote, /Test fixture, not a real result/);
    assert.equal(fx.receipt.state, 'refused');
    assert.equal(fx.receipt.resultLine, null);
    assert.equal(fx.receipt.comparison.ok, false);
    assert.ok(fx.receipt.reconciliation.reasons.length >= 1);

    const list = await (await fetch(`${base}/api/samples`)).json();
    assert.equal(list.defaultKey, DEFAULT);
    assert.ok(list.samples.every((s) => s.state !== 'refused'), 'the fixture is never listed among recorded orders');
    assert.equal(list.maxLiveFills, 1000);
    const real = await (await fetch(`${base}/api/sample/${DEFAULT}`)).json();
    assert.equal(real.receipt.state, 'receipt');

    const html = await (await fetch(`${base}/`)).text();
    assert.ok(!html.includes('<!--share-meta-->'));
    assert.ok(html.includes(`<meta property="og:description" content="${real.receipt.resultLine}">`));
    assert.ok(html.includes(`<meta property="og:image" content="${base}/brand/og.png">`));
    const proxied = await (await fetch(base, { headers: { 'x-forwarded-proto': 'https' } })).text();
    assert.ok(proxied.includes(`<meta property="og:image" content="${base.replace('http:', 'https:')}/brand/og.png">`));
    assert.ok(html.includes('href="/brand/mark.svg"'));
    assert.ok(html.includes('id="more-samples" hidden'));
    const icon = await fetch(`${base}/mark.svg`);
    assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
    assert.equal((await fetch(`${base}/brand/mark.svg`)).headers.get('content-type'), 'image/svg+xml');
    assert.equal((await fetch(`${base}/brand/display.woff2`)).headers.get('content-type'), 'font/woff2');
    assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'));
    assert.ok(!/COINGECKO_API_KEY|x-cg-/.test(html + readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')), 'no key handling in the client');

    const og = await fetch(`${base}/brand/og.png`);
    assert.equal(og.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await og.arrayBuffer());
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 630);
  } finally { await new Promise((r) => server.close(r)); }
});
