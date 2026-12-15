// Renders receipts computed by the server. No arithmetic that changes a result happens here; only formatting.

import { mountAttestationBadge } from './attestation.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');
const txLink = (sig) => `<a href="https://solscan.io/tx/${esc(sig)}" rel="noopener" target="_blank"><code>${esc(sig.slice(0, 8))}…</code><span class="sr"> on Solscan</span></a>`;
const acctLink = (a) => `<a href="https://solscan.io/account/${esc(a)}" rel="noopener" target="_blank" aria-label="View account ${esc(short(a))} on Solscan"><code>${esc(short(a))}</code></a>`;
const copyAddress = (a, label) => `<button type="button" class="copy-address" data-copy-address="${esc(a)}" aria-label="Copy ${label} address ${esc(short(a))}">Copy</button>`;
const chip = (kind, text) => `<span class="chip ${kind}">${esc(text)}</span>`;

function num(x, max = 4) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  const v = Number(x);
  const a = Math.abs(v);
  const digits = a === 0 ? 0 : a >= 1000 ? 2 : a >= 1 ? Math.min(max, 4) : a >= 0.01 ? Math.max(max, 4) : 8;
  return v.toLocaleString('en-US', { maximumFractionDigits: digits });
}
const signed = (x, d = 2) => { const v = Number(x.toFixed(d)); return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d); };
const sol = (lamports) => (lamports === null || lamports === undefined ? '—' : `${(Number(lamports) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 9 })} SOL`);
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const stamp = (iso) => `${new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
function every(sec) {
  if (!sec) return '';
  const units = [[604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [s, n] of units) if (sec % s === 0) return sec / s === 1 ? `every ${n}` : `every ${sec / s} ${n}s`;
  return `every ${sec} seconds`;
}
const resolution = (sec) => (sec % 3600 === 0 ? (sec === 3600 ? 'hourly' : sec === 86400 ? 'daily' : `${sec / 3600}-hour`) : `${Math.round(sec / 60)}-minute`);
const sym = (r, side) => r.tokens?.[side]?.symbol || short(side === 'input' ? r.summary.inputMint : r.summary.outputMint);

async function getJson(url, opts) {
  let res;
  try { res = await fetch(url, opts); } catch { throw new Error('Could not reach the receipt service. Check your connection, then try again.'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status}).`);
  return body;
}

function orderButton(o, { kind, tokens }) {
  const a = tokens?.input?.symbol || short(o.inputMint);
  const b = tokens?.output?.symbol || short(o.outputMint);
  const extra = kind === 'recorded' && o.failedCount ? ` · ${o.failedCount} failed attempt${o.failedCount === 1 ? '' : 's'}` : '';
  return `<li><button type="button" data-kind="${kind}" data-wallet="${esc(o.wallet)}" data-order="${esc(o.orderKey)}" aria-pressed="false">
    <span class="t">${kind === 'fixture' ? 'Refused example: ' : ''}${esc(num(o.inUsed))} ${esc(a)} → ${esc(b)}, ${o.fillCount} buy${o.fillCount === 1 ? '' : 's'} ${esc(every(o.cycleFrequencySec))}</span>
    <span class="s">${o.firstFillAt ? `${day(o.firstFillAt)} to ${day(o.lastFillAt)}` : 'no fills'} · wallet ${esc(short(o.wallet))}${extra}${kind === 'fixture' ? ' · one transaction withheld on purpose' : ''}</span>
  </button></li>`;
}

async function loadSamples() {
  const ul = $('#samples');
  try {
    const { samples, defaultKey, fixture } = await getJson('/api/samples');
    if (fixture) $('#fixture').innerHTML = orderButton(fixture, { kind: 'fixture', tokens: fixture.tokens });
    samples.sort((x, y) => (y.lastFillAt ?? '').localeCompare(x.lastFillAt ?? ''));
    const highlighted = samples.find((order) => order.orderKey === defaultKey);
    const counter = samples.find((order) => order.oneBuyPct < 0);
    const cases = [highlighted, counter].filter(Boolean);
    $('#case-pair').innerHTML = cases.filter(x => x.oneBuyPct !== null).map(x =>
      `<div><strong class="${x.oneBuyPct < 0 ? 'neg' : 'pos'}">${signed(x.oneBuyPct, 1)}%</strong><span>One buy · ${esc(x.tokens.output.symbol)} · ${x.fillCount} fills</span></div>`).join('');
    const ordered = [...new Set([...cases, ...samples])];
    const button = (o) => orderButton(o, { kind: 'recorded', tokens: o.tokens });
    ul.innerHTML = ordered.length ? ordered.slice(0, 2).map(button).join('') : '<li class="muted">No recorded orders are available. Try a public wallet address.</li>';
    $('#more-samples').hidden = ordered.length <= 2;
    $('#other-samples').innerHTML = ordered.slice(2).map(button).join('');
    const first = ul.querySelector(`button[data-order="${defaultKey}"]`) ?? ul.querySelector('button');
    if (first) openOrder(first, false);
  } catch (e) {
    ul.innerHTML = `<li class="msg err">${esc(e.message)} <button class="btn ghost" type="button" data-retry-samples>Try again</button></li>`;
  } finally { ul.setAttribute('aria-busy', 'false'); }
}

$('#wallet-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const wallet = $('#wallet').value.trim();
  const msg = $('#wallet-msg');
  const list = $('#live-orders');
  const btn = $('#wallet-btn');
  list.innerHTML = '';
  msg.className = 'msg';
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) {
    msg.className = 'msg err';
    msg.textContent = wallet ? 'That is not a Solana wallet address. Paste the public address, 32 to 44 characters.' : 'Paste a public wallet address first.';
    $('#wallet').focus();
    return;
  }
  btn.disabled = true;
  msg.textContent = 'Asking Jupiter for this wallet\'s completed recurring orders…';
  try {
    const r = await getJson(`/api/orders?wallet=${encodeURIComponent(wallet)}`);
    if (!r.history.length) {
      msg.textContent = `Jupiter lists no completed recurring orders for this wallet${r.activeCount ? `. It has ${r.activeCount} order${r.activeCount === 1 ? '' : 's'} still running; a receipt needs a finished one.` : '.'}`;
    } else {
      msg.textContent = `${r.history.length} completed order${r.history.length === 1 ? '' : 's'}. Reading the latest order first.`;
      list.innerHTML = [...r.history].sort((a, b) => (b.lastFillAt ?? '').localeCompare(a.lastFillAt ?? '')).map((o) => orderButton(o, { kind: 'live', tokens: o.tokens })).join('');
      await openOrder(list.querySelector('button'), true);
    }
  } catch (e) {
    msg.className = 'msg err';
    msg.textContent = e.message;
  } finally { btn.disabled = false; }
});

document.addEventListener('click', async (ev) => {
  if (ev.target.closest('[data-retry-samples]')) {
    $('#samples').setAttribute('aria-busy', 'true');
    return loadSamples();
  }
  if (ev.target.closest('[data-retry-order]')) {
    const selected = $('.orders button[aria-pressed="true"]');
    if (selected) return openOrder(selected, true);
  }
  const address = ev.target.closest('[data-copy-address]');
  if (address) {
    try {
      await navigator.clipboard.writeText(address.dataset.copyAddress);
      address.textContent = 'Copied';
      $('#address-msg').textContent = 'Address copied.';
    } catch {
      address.textContent = 'Copy blocked';
      $('#address-msg').textContent = 'This browser blocked copying. Open the account in Solscan to copy it.';
    }
    return;
  }
  const b = ev.target.closest('.orders button');
  if (b) return openOrder(b, true);
  const c = ev.target.closest('#copy-line');
  if (!c) return;
  const text = $('#result-line').textContent;
  const said = $('#copy-msg');
  try {
    await navigator.clipboard.writeText(text);
    said.textContent = 'Copied.';
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('#result-line'));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    said.textContent = 'Copying is blocked in this browser. The line is selected: press Ctrl or Cmd + C.';
  }
});

let current = 0;
async function openOrder(btn, focus) {
  const token = ++current;
  document.querySelectorAll('.orders button').forEach((x) => x.setAttribute('aria-pressed', String(x === btn)));
  const box = $('#receipt');
  const { kind, wallet, order } = btn.dataset;
  const network = $('#receipt-network');
  network.textContent = kind === 'fixture' ? 'Test fixture' : kind === 'live' ? 'Solana mainnet read' : 'Recorded mainnet data';
  try {
    let payload;
    if (kind === 'fixture') {
      box.innerHTML = '<div class="paper"><p class="muted">Opening the test fixture…</p></div>';
      payload = await getJson('/api/fixture/refused');
    } else if (kind === 'recorded') {
      box.innerHTML = '<div class="paper"><p class="muted">Opening the recorded order…</p></div>';
      payload = await getJson(`/api/sample/${order}`);
    } else {
      box.innerHTML = '<div class="paper"><h2 id="receipt-h">Reading the order</h2><div class="progress"><progress id="prog" aria-label="Reading order"></progress><span id="prog-t">Checking source data…</span></div><p class="muted">Reading from Jupiter, Solana mainnet and CoinGecko. Nothing is shown until every fill has been checked.</p></div>';
      const initial = await getJson(`/api/receipt?wallet=${wallet}&order=${order}`, { method: 'POST' });
      const { job } = initial;
      const stages = { retry: 'Re-reading transactions the RPC did not serve', history: 'Reading the order account\'s history', transactions: 'Checking transactions on Solana', marks: 'Fetching CoinGecko marks', quotes: 'Asking Jupiter for indicative quotes' };
      if (!job) payload = initial;
      while (!payload) {
        await new Promise((r) => setTimeout(r, 900));
        if (token !== current) return;
        const j = await getJson(`/api/job/${job}`);
        if (j.status === 'failed') throw new Error(j.error);
        if (j.status === 'done') { payload = j.result; break; }
        const p = j.progress;
        $('#prog').max = p.total; $('#prog').value = p.done;
        $('#prog-t').textContent = `${stages[p.stage] ?? p.stage}${p.stage === 'transactions' ? `: ${p.done} of ${p.total}` : '…'}`;
      }
    }
    if (token !== current) return;
    network.textContent = payload.dataState === 'fixture' ? 'Test fixture' : payload.dataState === 'live' ? 'Solana mainnet read' : 'Recorded mainnet data';
    box.innerHTML = render(payload.receipt, payload.dataState, payload.fixtureNote);
    if (payload.dataState !== 'fixture' && payload.receipt.state !== 'refused') mountAttestationBadge(box, payload.receipt);
  } catch (e) {
    if (token !== current) return;
    box.innerHTML = `<div class="paper"><h2 id="receipt-h">No receipt ${chip('refused', 'Not read')}</h2><div class="refusal"><p>${esc(e.message)}</p></div><button class="btn ghost retry-order" type="button" data-retry-order>Try again</button></div>`;
  }
  if (focus) { box.focus({ preventScroll: true }); box.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }
}

function render(r, dataState, fixtureNote) {
  const s = r.summary;
  const A = sym(r, 'input');
  const B = sym(r, 'output');
  const c = r.comparison;
  const srcChip = dataState === 'fixture' ? chip('fixture', 'Test fixture') : dataState === 'recorded' ? chip('recorded', 'Recorded') : chip('live', 'Live read');
  const srcWhen = dataState !== 'live' ? `Recorded from mainnet on ${stamp(r.source.recordedAt)}` : `Read live on ${stamp(r.source.readAt)}`;
  const head = `
    <p class="brand">Receipt ${srcChip}</p>
    ${fixtureNote ? `<p class="note fixture-note"><strong>${esc(fixtureNote)}</strong></p>` : ''}
    <h2 id="receipt-h">${esc(num(s.inUsed))} ${esc(A)} into ${esc(B)}, ${s.fillCount} buys ${esc(every(s.cycleFrequencySec))}</h2>
    <p class="r-meta accounts"><span>Wallet ${acctLink(s.wallet)} ${copyAddress(s.wallet, 'wallet')}</span><span>Order ${acctLink(s.orderKey)} ${copyAddress(s.orderKey, 'order')}</span></p>
    <p class="r-meta">${s.firstFillAt ? `${day(s.firstFillAt)} to ${day(s.lastFillAt)} · ` : ''}${esc(srcWhen)} via ${esc(r.source.rpc ?? 'Solana RPC')}${r.source.marksReadAt ? ` · CoinGecko marks read live on ${esc(stamp(r.source.marksReadAt))}` : ''}
    ${s.spentWholeBudget ? '' : ` · ended early: ${esc(num(s.inWithdrawn))} ${esc(A)} of ${esc(num(s.inDeposited))} was withdrawn unspent`}</p>`;

  if (r.state === 'refused') {
    return `<div class="paper r-head">${head}
      <div class="refusal" role="alert"><h3>No receipt: this order's history does not reconcile ${chip('refused', 'Refused')}</h3>
      <p>Jupiter's record and Solana's transactions disagree, so no totals, prices or comparisons are shown.</p>
      <ul>${r.reconciliation.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div></div>
      ${checksPaper(r)}`;
  }

  const fq = c.ok ? c.fillQuality : null;
  const single = c.ok ? c.cadences.find((x) => x.id === 'single') : null;
  const walletTotal = r.costs.wallet.totalLamports;
  const feePct = (r.costs.jupiterFee.rate * 100).toFixed(2);
  const answers = `<div class="answers">
    <div class="answer"><p class="q">You received</p><p class="a">${esc(num(s.outReceived))} ${esc(B)}</p>
      <p class="d">for ${esc(num(s.inUsed))} ${esc(A)}, after Jupiter's fee. ${chip('checked', 'Checked on Solana')}</p></div>
    <div class="answer"><p class="q">Fill quality against CoinGecko</p>
      ${fq ? `<p class="a ${fq.vsMarkBps < 0 && !fq.insideBand ? 'neg' : ''}">${signed(fq.vsMarkBps / 100)}%</p>
      <p class="d">${fq.vsMarkBps < 0 ? 'below' : 'above'} the ${resolution(c.resolutionSec)} mark at each fill, before the fee. ${fq.insideBand ? 'That is inside the range the mark itself moved between the two nearest price points, so it cannot be told apart from timing.' : 'That is outside the range the mark moved between the two nearest price points.'}</p>`
      : `<p class="a">Not priced</p><p class="d">${chip('na', 'Unavailable')} ${esc(c.message)}</p>`}</div>
    <div class="answer"><p class="q">Costs you paid</p><p class="a">${feePct}% + ${esc(sol(walletTotal))}</p>
      <p class="d">Jupiter's fee of ${esc(num(r.costs.jupiterFee.amount))} ${esc(B)}, and one network fee for opening the order. The keeper paid the network fee on every fill${r.failed.status === 'checked' && r.failed.attempts.length ? ' and every failed attempt' : ''}.</p></div>
  </div>`;

  const share = r.resultLine ? `<div class="share"><p class="q">Result in one line</p><p id="result-line" class="line">${esc(r.resultLine)}</p>
    <button type="button" class="btn ghost" id="copy-line">Copy result line</button> <span id="copy-msg" class="muted" role="status" aria-live="polite"></span></div>` : '';
  const renewal = single ? (Number(single.vsOrderedPct.toFixed(1)) > 0 ? 'Reconsider the cadence' :
    Number(single.vsOrderedPct.toFixed(1)) < 0 ? 'The recurring cadence won this time' : 'No meaningful cadence difference') : 'Not enough price evidence to compare';
  return `<div class="paper r-head">${head}<section class="renewal"><p class="brand">RENEWAL CHECK · HISTORICAL ONLY</p><h3>${renewal}</h3><p class="lede">${single ? 'This compares the same budget on this order’s dates. It does not predict the next order.' : 'Verified fills do not establish what choosing another cadence would have returned.'}</p></section>${answers}${share}</div>
    ${cadencePaper(r, A, B, single)}
    ${costsPaper(r, A, B)}
    ${failedPaper(r)}
    ${checksPaper(r)}
    ${fillsPaper(r, A, B)}
    ${methodPaper(r, A, B)}`;
}

function cadencePaper(r, A, B, single) {
  const c = r.comparison;
  const s = r.summary;
  if (!c.ok) {
    return `<div class="paper"><h2>Same budget, other cadences ${chip('na', 'Unavailable')}</h2>
      <div class="refusal"><p>${esc(c.message)}</p><p>The fills and fees below are still checked against Solana.</p></div></div>`;
  }
  const names = { as_ordered: `Your order: ${every(s.cycleFrequencySec)}`, single: `One buy when the order was created (${day(s.createdAt)})` };
  const rows = c.cadences.map((x) => {
    const name = names[x.id] ?? `Fewer, larger buys: ${every(x.intervalSec)}`;
    const you = x.id === 'as_ordered';
    const size = you ? '—' : x.sizeEffectPct === null ? chip('na', 'No quote') : `${signed(x.sizeEffectPct, 2)}%`;
    return `<tr class="${you ? 'you' : ''}"><td>${esc(name)}</td><td>${x.buys}</td><td>${esc(num(x.out))}</td>
      <td class="${you ? '' : x.diffOut > 0 ? 'pos' : 'neg'}">${you ? '—' : `${signed(x.vsOrderedPct)}%<br><small>${signed(x.diffOut, 4)} ${esc(B)}</small>`}</td><td>${size}</td></tr>`;
  }).join('');
  const better = single.diffOut > 0;
  const lost = c.cadences.filter((x) => x.id !== 'as_ordered' && x.diffOut < 0).length;
  const reading = `<p class="explain">Over these dates, one buy at creation would have bought <strong>${Math.abs(single.vsOrderedPct).toFixed(1)}% ${better ? 'more' : 'less'}</strong> ${esc(B)} than spreading it out, because ${esc(B)} was ${better ? 'cheaper' : 'dearer'} in ${esc(A)} on ${day(s.createdAt)} than on average across the fills.
    ${c.cadences.length > 2 ? (lost ? `${lost} of the ${c.cadences.length - 1} alternatives did worse than your cadence.` : 'Every alternative did better than your cadence over this period.') : ''}
    This is what the price path did during this one order. It says nothing about the next one.</p>`;
  return `<div class="paper"><h2>Same budget, other cadences ${chip('sim', 'Simulated')}</h2>
    ${reading}
    <div class="tablewrap" tabindex="0" role="region" aria-label="Table, scrolls sideways"><table>
      <caption>Every row spends the same ${esc(num(c.budget))} ${esc(A)}, is priced at CoinGecko ${resolution(c.resolutionSec)} marks, and pays the same ${(r.costs.jupiterFee.rate * 100).toFixed(2)}% Jupiter fee. Merged buys happen on the first date of the buys they replace.</caption>
      <thead><tr><th scope="col">Cadence</th><th scope="col">Buys</th><th scope="col">${esc(B)} at marks ${chip('sim', 'Simulated')}</th><th scope="col">Against your cadence</th><th scope="col">Size effect today ${chip('ind', 'Indicative')}</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <div class="note"><strong>What cadence can and cannot change.</strong> The ${(r.costs.jupiterFee.rate * 100).toFixed(2)}% fee is a share of each buy, so it is the same on every row. Your network cost is one opening transaction whatever the cadence. Only two things move: the prices on the dates you buy, and how much a larger buy shifts the price. The size effect is from Jupiter quotes taken ${c.quotesTakenAt ? `on ${stamp(c.quotesTakenAt)}` : 'now'}, not during the order, so it is shown beside the simulation and not added into it.</div>
  </div>`;
}

function costsPaper(r, A, B) {
  const w = r.costs.wallet;
  const k = r.costs.keeper;
  const f = r.failed;
  const rent = w.rentDepositLamports !== null ? `<dt>Rent deposit <small>${w.rentReturnedLamports !== null ? `Held while the order ran. ${sol(w.rentReturnedLamports)} came back when it closed.` : 'Held while the order ran. The return was not verified here.'}</small></dt><dd>${esc(sol(w.rentDepositLamports))}<small>${w.rentReturnedLamports === w.rentDepositLamports ? 'returned in full' : 'deposit'}</small></dd>` : '';
  return `<div class="paper"><h2>Who paid what ${chip('checked', 'Checked on Solana')}</h2>
    <div class="cols"><div><h3>You paid</h3><dl class="split">
      <dt>Jupiter fee <small>${(r.costs.jupiterFee.rate * 100).toFixed(3)}% of each fill, taken in ${esc(B)}. Does not change with cadence.</small></dt><dd>${esc(num(r.costs.jupiterFee.amount))} ${esc(B)}</dd>
      <dt>Network fee to open the order <small>The one transaction your wallet signed.</small></dt><dd>${esc(sol(w.openFeeLamports))}</dd>
      ${Number(w.fillFeeLamports) > 0 ? `<dt>Network fees on fills your wallet paid</dt><dd>${esc(sol(w.fillFeeLamports))}</dd>` : ''}
      ${Number(w.closeFeeLamports) > 0 ? `<dt>Network fee to close the order <small>Your wallet closed it.</small></dt><dd>${esc(sol(w.closeFeeLamports))}</dd>` : ''}
      <dt>Network fees on failed attempts</dt><dd>${f.status === 'checked' ? esc(sol(w.failedFeeLamports)) : chip('na', 'Not checked')}</dd>
      ${rent}
    </dl></div>
    <div><h3>The keeper paid</h3><dl class="split">
      <dt>Network fees on ${r.summary.fillCount} fills <small>Jupiter's keeper wallet signs and pays for each fill.</small></dt><dd>${esc(sol(k.fillFeeLamports))}</dd>
      <dt>Network fees on failed attempts <small>${f.status === 'checked' ? `${f.attempts.filter((a) => a.paidBy !== 'wallet').length} failed attempt${f.attempts.filter((a) => a.paidBy !== 'wallet').length === 1 ? '' : 's'} on this order.` : esc(f.reason)}</small></dt><dd>${f.status === 'checked' ? esc(sol(String(BigInt(k.failedFeeLamports) + BigInt(f.otherPaidLamports)))) : chip('na', 'Not checked')}</dd>
    </dl><p class="muted">Keeper costs are shown for completeness. They did not come out of your wallet.</p></div></div></div>`;
}

function failedPaper(r) {
  const f = r.failed;
  if (f.status !== 'checked') {
    return `<div class="paper"><h2>Failed attempts ${chip('na', 'Not checked')}</h2><p>${esc(f.reason)} Failed attempts are only counted from the order account's own history, so none are claimed here.</p></div>`;
  }
  if (!f.attempts.length) {
    return `<div class="paper"><h2>Failed attempts ${chip('checked', 'Checked on Solana')}</h2><p>None. All ${f.signaturesRead} transactions in this order account's history succeeded.</p></div>`;
  }
  const who = { wallet: 'Your wallet', keeper: 'Keeper', other: 'Another signer' };
  const paidByWallet = f.attempts.some((a) => a.paidBy === 'wallet');
  return `<div class="paper"><h2>Failed attempts ${chip('checked', 'Checked on Solana')}</h2>
    <p class="explain">${f.attempts.length} of the ${f.signaturesRead} transactions in this order account's history failed. ${paidByWallet ? 'At least one was paid by your wallet.' : '<strong>None cost you anything:</strong> the fee payer on each was not your wallet.'} Only transactions that touch this order's account are counted; other failed transactions in the wallet are not.</p>
    <div class="tablewrap" tabindex="0" role="region" aria-label="Table, scrolls sideways"><table><thead><tr><th scope="col">When (UTC)</th><th scope="col" class="l">Transaction</th><th scope="col" class="l">Fee payer</th><th scope="col">Network fee</th><th scope="col" class="l">Error</th></tr></thead>
    <tbody>${f.attempts.map((a) => `<tr><td>${esc(stamp(new Date(a.blockTime * 1000).toISOString()).replace(' UTC', ''))}</td><td class="l">${txLink(a.signature)}</td><td class="l">${who[a.paidBy]} ${acctLink(a.payer)}</td><td>${esc(sol(a.feeLamports))}</td><td class="l">${esc(a.error)}</td></tr>`).join('')}</tbody></table></div></div>`;
}

function checksPaper(r) {
  const ok = r.reconciliation.status === 'reconciled';
  return `<div class="paper"><h2>Reconciliation ${ok ? chip('checked', 'Reconciled') : chip('refused', 'Refused')}</h2>
    <p class="explain">Jupiter's order record is compared with Solana's own transaction data, in raw token units with no rounding. If any check fails, no receipt is produced.</p>
    <ul class="checks">${r.reconciliation.checks.map((x) => `<li class="${x.pass ? '' : 'fail'}">${x.pass ? '' : '<strong>Failed: </strong>'}${esc(x.label)}${x.detail ? `<small>${esc(x.detail)}</small>` : ''}</li>`).join('')}</ul></div>`;
}

function fillsPaper(r, A, B) {
  const priced = r.comparison.ok;
  return `<div class="paper"><h2>Every fill ${chip('checked', 'Checked on Solana')}</h2>
    <details><summary>Show all ${r.stubs.length} fills</summary>
    <div class="tablewrap" tabindex="0" role="region" aria-label="Table, scrolls sideways"><table><thead><tr><th scope="col">When (UTC)</th><th scope="col">${esc(A)} spent</th><th scope="col">${esc(B)} received</th><th scope="col">Jupiter fee (${esc(B)})</th><th scope="col">Against mark</th><th scope="col">Network fee, paid by</th><th scope="col" class="l">Transaction</th></tr></thead>
    <tbody>${r.stubs.map((x) => `<tr><td>${esc(stamp(x.time).replace(' UTC', ''))}</td><td>${esc(x.input)}</td><td>${esc(x.output)}</td><td>${esc(x.fee)}</td>
      <td>${priced && x.vsMarkBps !== null ? `${signed(x.vsMarkBps / 100)}%${x.insideBand ? '' : ' *'}` : '—'}</td><td>${esc(sol(x.networkFeeLamports))}, ${x.paidBy === 'wallet' ? 'you' : 'keeper'}</td><td class="l">${txLink(x.txId)}</td></tr>`).join('')}</tbody></table></div>
    ${priced ? '<p class="muted">* outside the range the mark moved between its two nearest price points.</p>' : ''}</details></div>`;
}

function methodPaper(r, A, B) {
  const c = r.comparison;
  return `<div class="paper"><h2>How each number is made</h2><ul class="method">
    <li><strong>Fills and fees:</strong> Jupiter Recurring API (<code>getRecurringOrders</code>), each fill then read from Solana mainnet with <code>getTransaction</code>. Amounts are compared in raw units.</li>
    <li><strong>Failed attempts and fee payers:</strong> the order account's full signature history (<code>getSignaturesForAddress</code>); the fee payer is the first signer of each transaction.</li>
    <li><strong>Marks:</strong> CoinGecko <code>/coins/{id}/market_chart/range</code> in USD for ${esc(r.marks.input?.id ?? A)} and ${esc(r.marks.output?.id ?? B)}${c.ok ? `, at ${resolution(c.resolutionSec)} resolution. The mark at a fill is interpolated between the two nearest points, and the range between those points is the stated uncertainty` : ''}. A mark is never extrapolated; if a point is missing the comparison is withheld.</li>
    <li><strong>Other cadences:</strong> a simulation at those marks with the same fee rate. It ignores price impact, which is shown separately from Jupiter quotes taken today.</li>
    <li><strong>Not included:</strong> any forecast, any advice on what to buy, and any failed transaction that does not touch this order's account.</li></ul></div>`;
}

loadSamples();
