import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { buildReceipt } from '../src/domain/receipt.js';
import { compareCadences, groupSizes, sizeEffectPct } from '../src/domain/compare.js';
import { markAt, seriesResolutionSec } from '../src/domain/marks.js';
import { toBig, sumBig, impliedDecimals, rawToNumber, rawToString } from '../src/domain/amounts.js';
import { failedAttempts } from '../src/domain/reconcile.js';
import { summarizeTx } from '../src/adapters/solana.js';
import { makeInputs, USER, KEEPER, T0 } from './fixture.js';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const cadence = (r, id) => r.comparison.cadences.find((c) => c.id === id);

test('raw amounts stay exact', () => {
  assert.equal(sumBig(['9007199254740993', '1']), 9007199254740994n);
  assert.throws(() => toBig(2 ** 60));
  assert.throws(() => toBig('1.5'));
  assert.equal(impliedDecimals('3734800129301', '37.34800129301'), 11);
  assert.equal(impliedDecimals('50000000000', '50'), 9);
  assert.equal(rawToString(3734800129301n, 11), '37.34800129301');
  near(rawToNumber('1612903225', 9), 1.612903225);
});

test('flat price: every cadence gives the same amount, fee is 0.1% of gross', () => {
  const r = buildReceipt(makeInputs());
  assert.equal(r.state, 'receipt');
  assert.equal(r.reconciliation.status, 'reconciled');
  // 4 buys of 100 at $10 = 40 gross; fee 0.04; net 39.96
  assert.equal(r.costs.jupiterFee.raw, '4000000');
  near(r.costs.jupiterFee.rate, 0.001);
  near(r.comparison.actualNet, 39.96);
  near(r.comparison.fillQuality.vsMarkBps, 0, 1e-6);
  for (const c of r.comparison.cadences) near(c.out, 39.96);
  near(cadence(r, 'single').vsOrderedPct, 0, 1e-6);
});

test('falling price: consolidating early loses, by the exact amount', () => {
  const r = buildReceipt(makeInputs({ prices: [10, 8, 5, 4] }));
  // as ordered: 100/10 + 100/8 + 100/5 + 100/4 = 67.5 gross, 67.4325 net
  near(cadence(r, 'as_ordered').out, 67.5 * 0.999);
  // single buy at open: 400/10 = 40 gross
  near(cadence(r, 'single').out, 40 * 0.999);
  assert.ok(cadence(r, 'single').diffOut < 0);
  // every 2: 200/10 + 200/5 = 60 gross
  near(cadence(r, 'every_2').out, 60 * 0.999);
  near(cadence(r, 'every_2').vsOrderedPct, (60 / 67.5 - 1) * 100);
  assert.equal(cadence(r, 'every_2').buys, 2);
});

test('rising price: the single buy wins', () => {
  const r = buildReceipt(makeInputs({ prices: [4, 5, 8, 10] }));
  near(cadence(r, 'single').out, 100 * 0.999);
  assert.ok(cadence(r, 'single').diffOut > 0);
});

test('the percentage fee is identical across cadences', () => {
  const r = buildReceipt(makeInputs({ prices: [10, 8, 5, 4], feeBps: 25n }));
  near(r.costs.jupiterFee.rate, 0.0025, 1e-6);
  for (const c of r.comparison.cadences) {
    const gross = c.out / (1 - r.costs.jupiterFee.rate);
    near((gross - c.out) / gross, 0.0025, 1e-6);
  }
});

test('zero fees', () => {
  const r = buildReceipt(makeInputs({ feeBps: 0n, networkFee: 0 }));
  assert.equal(r.state, 'receipt');
  assert.equal(r.costs.jupiterFee.raw, '0');
  assert.equal(r.costs.jupiterFee.rate, 0);
  assert.equal(r.costs.wallet.totalLamports, '0');
  assert.equal(r.costs.keeper.fillFeeLamports, '0');
  near(r.comparison.actualNet, 40);
});

test('fills worse than the mark are measured in basis points', () => {
  const r = buildReceipt(makeInputs({ fillVsMarkBps: -50n }));
  near(r.comparison.fillQuality.vsMarkBps, -50, 1e-6);
  assert.equal(r.stubs.length, 4);
  near(r.stubs[0].vsMarkBps, -50, 1e-6);
});

test('network fees: wallet pays the open, keeper pays fills', () => {
  const r = buildReceipt(makeInputs({ networkFee: 5000 }));
  assert.equal(r.costs.wallet.openFeeLamports, '5000');
  assert.equal(r.costs.wallet.totalLamports, '5000');
  assert.equal(r.costs.wallet.rentDepositLamports, '5000000');
  assert.equal(r.costs.keeper.fillFeeLamports, '20000');
  assert.ok(r.stubs.every((s) => s.paidBy === 'keeper'));
});

test('failed attempts are attributed by payer and only from the order account history', () => {
  const r = buildReceipt(makeInputs({ failed: [{ payer: KEEPER, fee: 7000 }, { payer: KEEPER, fee: 9000 }, { payer: USER, fee: 6000 }, { payer: 'SomeoneElse', fee: 1 }] }));
  assert.equal(r.failed.status, 'checked');
  assert.equal(r.failed.attempts.length, 4);
  assert.equal(r.failed.keeperPaidLamports, '16000');
  assert.equal(r.failed.walletPaidLamports, '6000');
  assert.equal(r.failed.otherPaidLamports, '1');
  assert.equal(r.costs.wallet.totalLamports, '11000');
  assert.equal(r.state, 'receipt');
});

test('failed attempts are not claimed when history is missing, truncated or incomplete', () => {
  const i = makeInputs({ failed: [{ payer: KEEPER, fee: 7000 }] });
  assert.equal(buildReceipt({ ...i, sigHistory: null }).failed.status, 'not_checked');
  assert.equal(buildReceipt({ ...i, sigHistory: { ...i.sigHistory, truncated: true } }).failed.status, 'not_checked');
  assert.equal(buildReceipt({ ...i, sigHistory: { signatures: i.sigHistory.signatures.slice(1), truncated: false } }).failed.status, 'not_checked');
  const txs = { ...i.txs }; delete txs.failed0;
  assert.equal(failedAttempts(i.order, i.sigHistory, txs).status, 'not_checked');
  // a failed transaction that does not touch the order account is never counted
  const stray = { ...i.txs, failed0: { ...i.txs.failed0, accounts: [KEEPER] } };
  assert.equal(failedAttempts(i.order, i.sigHistory, stray).status, 'not_checked');
  assert.equal(buildReceipt({ ...i, sigHistory: null }).costs.wallet.failedFeeLamports, null);
});

test('refuses when a fill transaction is missing', () => {
  const i = makeInputs();
  delete i.txs.fill2;
  const r = buildReceipt(i);
  assert.equal(r.state, 'refused');
  assert.equal(r.comparison.ok, false);
  assert.equal(r.comparison.reason, 'unreconciled');
  assert.ok(r.reconciliation.reasons.some((x) => /match/.test(x)));
});

test('refuses when totals, amounts, payer, time or the opening deposit do not reconcile', () => {
  const cases = [
    (i) => { i.order.rawOutReceived = String(BigInt(i.order.rawOutReceived) + 1n); },
    (i) => { i.order.rawInUsed = '1'; },
    (i) => { i.txs.fill1.tokens[1].delta = String(BigInt(i.txs.fill1.tokens[1].delta) - 1n); },
    (i) => { i.txs.fill1.tokens[0].delta = '-1'; },
    (i) => { i.txs.fill0.payer = USER; },
    (i) => { i.txs.fill0.blockTime += 3600; },
    (i) => { i.txs.fill3.err = { InstructionError: [0, 'Custom'] }; },
    (i) => { i.txs.fill3.tokens.pop(); },
    (i) => { i.txs.fill3.accounts = [KEEPER]; },
    (i) => { i.txs.open.payer = KEEPER; },
    (i) => { i.txs.open.tokens[0].delta = '5'; },
    (i) => { delete i.txs.open; },
    (i) => { i.order.trades.push({ ...i.order.trades[0] }); },
    (i) => { i.order.trades[0].outputMint = 'Other'; },
    (i) => { i.order.trades = []; },
  ];
  cases.forEach((mutate, n) => {
    const i = makeInputs();
    mutate(i);
    const r = buildReceipt(i);
    assert.equal(r.state, 'refused', `case ${n}`);
    assert.equal(r.comparison.ok, false, `case ${n}`);
    assert.ok(r.reconciliation.reasons.length > 0, `case ${n}`);
  });
});

test('marks: no extrapolation, no bridging of gaps, reasons are passed on', () => {
  const i = makeInputs();
  const s = i.marks.output.series;
  assert.equal(seriesResolutionSec(s), 3600);
  assert.equal(markAt(s, s[0][0] - 1).ok, false);
  assert.equal(markAt(s, s[s.length - 1][0] + 1).ok, false);
  near(markAt(s, T0 + 1800_000).price, 10);
  // remove a day of marks around the second fill
  const gapped = s.filter(([t]) => t < T0 + 12 * 3600_000 || t > T0 + 36 * 3600_000);
  const r = buildReceipt({ ...i, marks: { ...i.marks, output: { id: 'out', series: gapped } } });
  assert.equal(r.state, 'partial');
  assert.equal(r.reconciliation.status, 'reconciled');
  assert.equal(r.comparison.ok, false);
  assert.equal(r.comparison.reason, 'marks');
  for (const error of ['outside_public_window', 'not_listed', 'rate_limited', 'unavailable']) {
    const x = buildReceipt({ ...i, marks: { ...i.marks, output: { error } } });
    assert.equal(x.state, 'partial');
    assert.equal(x.comparison.detail, error);
    assert.ok(x.comparison.message.length > 20);
    assert.equal(x.stubs[0].vsMarkBps, null);
  }
});

test('cadence helpers', () => {
  assert.deepEqual(groupSizes(31), [2, 4, 8]);
  assert.deepEqual(groupSizes(5), [2]);
  assert.deepEqual(groupSizes(3), []);
  assert.equal(compareCadences({ fills: [], feeRate: 0 }).ok, false);
  near(sizeEffectPct({ inAmount: '100', outAmount: '1000' }, { inAmount: '1000', outAmount: '9900' }), -1);
  assert.equal(sizeEffectPct({ inAmount: '100', outAmount: '0' }, { inAmount: '1000', outAmount: '9900' }), null);
});

test('indicative quotes attach a size effect; absent quotes leave it empty', () => {
  const i = makeInputs();
  const r0 = buildReceipt(i);
  assert.equal(cadence(r0, 'single').sizeEffectPct, null);
  const r = buildReceipt({ ...i, quotes: { takenAt: 'now', base: { inAmount: '100', outAmount: '1000' }, sizes: { single: { inAmount: '400', outAmount: '3960' }, every_2: null } } });
  near(cadence(r, 'single').sizeEffectPct, -1);
  assert.equal(cadence(r, 'every_2').sizeEffectPct, null);
  assert.equal(cadence(r, 'as_ordered').sizeEffectPct, 0);
});

test('transaction summary reads payer, fee and balance changes', () => {
  const tx = summarizeTx('sig', {
    slot: 1, blockTime: 10,
    transaction: { message: { accountKeys: [{ pubkey: 'P' }, { pubkey: 'A' }, { pubkey: 'B' }] } },
    meta: { err: null, fee: 5000, preBalances: [10000, 5, 0], postBalances: [5000, 5, 0],
      preTokenBalances: [{ accountIndex: 1, owner: 'O', mint: 'M', uiTokenAmount: { amount: '100' } }],
      postTokenBalances: [{ accountIndex: 1, owner: 'O', mint: 'M', uiTokenAmount: { amount: '40' } }, { accountIndex: 2, owner: 'U', mint: 'M', uiTokenAmount: { amount: '60' } }],
      logMessages: ['Program X invoke [1]', 'Program log: Instruction: Fill'] },
  });
  assert.equal(tx.payer, 'P');
  assert.equal(tx.fee, 5000);
  assert.deepEqual(tx.lamports, [{ account: 'P', delta: '-5000' }]);
  assert.deepEqual(tx.tokens.map((t) => t.delta), ['-60', '60']);
  assert.equal(summarizeTx('x', null), null);
});

test('recorded mainnet samples reconcile, and their receipts are reproducible', () => {
  const dir = new URL('../data/sample/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json');
  assert.ok(files.length > 0);
  for (const f of files) {
    const inputs = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    const a = buildReceipt(inputs);
    assert.deepEqual(a, buildReceipt(JSON.parse(JSON.stringify(inputs))));
    assert.equal(a.reconciliation.status, 'reconciled', `${f}: ${a.reconciliation.reasons.join('; ')}`);
    assert.equal(a.failed.status, 'checked', f);
    for (const x of a.failed.attempts) assert.notEqual(x.paidBy, 'wallet', f);
  }
  const ore = JSON.parse(readFileSync(new URL('iuazGA1UjAQoLd6yrNPBfgy6AN1QeDJsjBy4TLcccbU.json', dir), 'utf8'));
  const r = buildReceipt(ore);
  assert.equal(r.summary.fillCount, 31);
  assert.equal(r.costs.wallet.totalLamports, '29885');
  assert.equal(r.costs.jupiterFee.raw, '3738538652');
  near(r.costs.jupiterFee.rate, 0.001, 1e-6);
});
