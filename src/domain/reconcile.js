// Cross-checks Jupiter's reported order against Solana transaction metadata.
// Inputs are plain data: the order as Jupiter returns it, and transaction summaries (see adapters/solana.js).

import { toBig, sumBig } from './amounts.js';

export const WSOL = 'So11111111111111111111111111111111111111112';
const TIME_TOLERANCE_SEC = 120;
const MAX_RENT_LAMPORTS = 20_000_000n; // a close can return rent with a SOL fill; more than this is not rent

const tokenDelta = (tx, pred) => sumBig(tx.tokens.filter(pred).map((t) => t.delta));
const lamportDelta = (tx, account) => sumBig(tx.lamports.filter((l) => l.account === account).map((l) => l.delta));

function check(id, label, pass, detail = '') {
  return { id, label, pass, detail };
}

// Returns { status: 'reconciled' | 'refused', checks, reasons, fills, open, close }.
export function reconcileOrder(order, txs) {
  const checks = [];
  const user = order.userPubkey;
  const key = order.orderKey;
  const trades = order.trades ?? [];
  const fills = trades.filter((t) => t.action === 'Fill');
  const other = trades.filter((t) => t.action !== 'Fill');

  checks.push(check('entries', 'Every entry Jupiter lists is a fill', other.length === 0,
    other.length ? `${other.length} entries with other actions: ${[...new Set(other.map((t) => t.action))].join(', ')}` : `${fills.length} fills`));

  checks.push(check('has_fills', 'The order has at least one fill', fills.length > 0, `${fills.length} fills`));

  const ids = fills.map((t) => t.txId);
  checks.push(check('unique', 'No fill transaction is listed twice', new Set(ids).size === ids.length));

  const sameMints = fills.every((t) => t.inputMint === order.inputMint && t.outputMint === order.outputMint);
  checks.push(check('mints', 'Every fill trades the order\'s own token pair', sameMints));

  const sumIn = sumBig(fills.map((t) => t.rawInputAmount));
  const sumOut = sumBig(fills.map((t) => t.rawOutputAmount));
  checks.push(check('sum_in', 'Fill inputs add up to the amount the order says it spent', sumIn === toBig(order.rawInUsed),
    `${sumIn} vs ${order.rawInUsed} (raw units)`));
  checks.push(check('sum_out', 'Fill outputs add up to the amount the order says it received', sumOut === toBig(order.rawOutReceived),
    `${sumOut} vs ${order.rawOutReceived} (raw units)`));

  // Fill transactions on Solana.
  const bad = [];
  const outFills = [];
  for (const t of fills) {
    const tx = txs[t.txId];
    const problems = [];
    let rentReturned = 0n;
    if (!tx) problems.push('transaction not found on Solana');
    else {
      if (tx.err) problems.push('transaction failed on Solana');
      if (!tx.accounts.includes(key)) problems.push('does not reference the order account');
      if (tx.payer !== t.keeper) problems.push('fee payer is not the keeper Jupiter names');
      const confirmed = Date.parse(t.confirmedAt) / 1000;
      if (!(Math.abs(confirmed - tx.blockTime) <= TIME_TOLERANCE_SEC)) problems.push('block time differs from Jupiter\'s time');
      const spent = -tokenDelta(tx, (x) => x.owner === key && x.mint === order.inputMint);
      if (spent !== toBig(t.rawInputAmount)) problems.push(`order account spent ${spent}, Jupiter says ${t.rawInputAmount}`);
      let got = tokenDelta(tx, (x) => x.owner === user && x.mint === order.outputMint);
      if (got === 0n && order.outputMint === WSOL && tx.payer !== user) {
        // SOL is delivered unwrapped. The closing fill also returns the order's rent in the same transfer.
        const lam = lamportDelta(tx, user);
        const extra = lam - toBig(t.rawOutputAmount);
        if (extra === 0n) got = lam;
        else if (t.txId === order.closeTx && extra > 0n && extra <= MAX_RENT_LAMPORTS) { got = lam - extra; rentReturned = extra; }
        else got = lam;
      }
      if (got !== toBig(t.rawOutputAmount)) problems.push(`wallet received ${got}, Jupiter says ${t.rawOutputAmount}`);
      const feeSeen = tx.tokens.some((x) => x.mint === t.feeMint && x.owner !== user && toBig(x.delta) === toBig(t.rawFeeAmount))
        || (t.feeMint === WSOL && tx.lamports.some((l) => l.account !== user && toBig(l.delta) === toBig(t.rawFeeAmount)));
      if (toBig(t.rawFeeAmount) > 0n && !feeSeen) problems.push('Jupiter fee transfer not found');
    }
    if (problems.length) bad.push({ txId: t.txId, problems });
    outFills.push({ ...t, tx: tx ?? null, rentReturned: rentReturned.toString(), problems });
  }
  checks.push(check('fill_txs', 'Each fill matches its Solana transaction (amounts, fee, payer, time)', bad.length === 0,
    bad.length ? `${bad.length} of ${fills.length} do not match; first: ${bad[0].txId.slice(0, 8)}… ${bad[0].problems[0]}` : `${fills.length} of ${fills.length} match`));

  // Opening transaction.
  const openTx = txs[order.openTx];
  let open = null;
  if (!openTx) checks.push(check('open_tx', 'The opening transaction is on Solana and signed by the wallet', false, 'not found'));
  else {
    const deposited = tokenDelta(openTx, (x) => x.owner === key && x.mint === order.inputMint);
    const ok = !openTx.err && openTx.payer === user && deposited === toBig(order.rawInDeposited);
    checks.push(check('open_tx', 'The opening transaction is on Solana, signed by the wallet, and deposits the budget', ok,
      ok ? '' : `payer ${openTx.payer.slice(0, 6)}…, deposited ${deposited} vs ${order.rawInDeposited}`));
    const walletLamports = lamportDelta(openTx, user);
    const solDeposit = order.inputMint === WSOL ? toBig(order.rawInDeposited) : 0n;
    open = {
      signature: order.openTx,
      blockTime: openTx.blockTime,
      feeLamports: String(openTx.fee),
      rentLamports: (-walletLamports - BigInt(openTx.fee) - solDeposit).toString(),
    };
  }

  // Closing transaction (optional evidence, not a refusal condition).
  let close = null;
  const closeTx = order.closeTx ? txs[order.closeTx] : null;
  if (closeTx && !closeTx.err) {
    const closingFill = outFills.find((f) => f.txId === order.closeTx);
    let returned = null;
    if (closeTx.payer !== user) {
      if (order.outputMint !== WSOL) returned = lamportDelta(closeTx, user);
      else if (closingFill) returned = toBig(closingFill.rentReturned);
    }
    close = {
      signature: order.closeTx,
      blockTime: closeTx.blockTime,
      payer: closeTx.payer,
      paidByUser: closeTx.payer === user,
      feeLamports: String(closeTx.fee),
      rentReturnedLamports: returned === null ? null : returned.toString(),
    };
  }

  const reasons = checks.filter((c) => !c.pass).map((c) => c.detail ? `${c.label}: ${c.detail}` : c.label);
  return { status: reasons.length ? 'refused' : 'reconciled', checks, reasons, fills: outFills, open, close };
}

// Failed attempts are read from the order account's own signature history, so attribution is not inferred.
// history: { signatures: [{ signature, err, blockTime }], truncated } for the order account, or null when it was not read.
export function failedAttempts(order, history, txs) {
  const sigs = history?.signatures;
  const fills = (order.trades ?? []).filter((t) => t.action === 'Fill');
  if (!Array.isArray(sigs) || sigs.length === 0) return { status: 'not_checked', reason: 'The RPC returned no signature history for the order account.' };
  if (history.truncated) return { status: 'not_checked', reason: 'The order account has more history than was read.' };
  const seen = new Set(sigs.map((s) => s.signature));
  const missing = fills.filter((t) => !seen.has(t.txId)).length;
  if (missing) return { status: 'not_checked', reason: `The signature history is incomplete: ${missing} known fills are missing from it.` };
  const keepers = new Set(fills.map((t) => t.keeper));
  const attempts = [];
  for (const s of sigs.filter((x) => x.err)) {
    const tx = txs[s.signature];
    if (!tx) return { status: 'not_checked', reason: `Failed transaction ${s.signature.slice(0, 8)}… could not be read.` };
    if (!tx.accounts.includes(order.orderKey)) return { status: 'not_checked', reason: 'A failed transaction does not reference the order account.' };
    attempts.push({
      signature: s.signature,
      blockTime: tx.blockTime,
      payer: tx.payer,
      paidBy: tx.payer === order.userPubkey ? 'wallet' : keepers.has(tx.payer) ? 'keeper' : 'other',
      feeLamports: String(tx.fee),
      error: tx.errorText ?? JSON.stringify(tx.err),
    });
  }
  const sum = (who) => sumBig(attempts.filter((a) => a.paidBy === who).map((a) => a.feeLamports)).toString();
  return {
    status: 'checked',
    attempts,
    signaturesRead: sigs.length,
    walletPaidLamports: sum('wallet'),
    keeperPaidLamports: sum('keeper'),
    otherPaidLamports: sum('other'),
  };
}
