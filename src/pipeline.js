// Gathers the inputs for one order from Jupiter, Solana and CoinGecko. The domain layer does the rest.

import { getTransactionSummary, getSignatureHistory } from './adapters/solana.js';
import { getQuote } from './adapters/jupiter.js';
import { resolveToken, marksRange } from './adapters/coingecko.js';
import { groupSizes } from './domain/compare.js';
import { toBig, sumBig } from './domain/amounts.js';

export class TooLargeError extends Error {}
export class ReadError extends Error {}

// CoinGecko marks for the span of one order, two days either side of its first and last transaction.
export async function gatherMarks(order, txs) {
  const fills = (order.trades ?? []).filter((t) => t.action === 'Fill');
  const [tin, tout] = [await resolveToken(order.inputMint), await resolveToken(order.outputMint)];
  const times = [txs[order.openTx]?.blockTime, ...fills.map((t) => txs[t.txId]?.blockTime ?? Date.parse(t.confirmedAt) / 1000)].filter(Boolean);
  const from = Math.min(...times) - 2 * 86400;
  const to = Math.min(Math.max(...times) + 2 * 86400, Date.now() / 1000);
  return {
    marks: {
      input: tin.ok ? await marksRange(tin.id, from, to) : { error: tin.error },
      output: tout.ok ? await marksRange(tout.id, from, to) : { error: tout.error },
    },
    tokens: {
      input: tin.ok ? { symbol: tin.symbol, name: tin.name, id: tin.id } : { symbol: null },
      output: tout.ok ? { symbol: tout.symbol, name: tout.name, id: tout.id } : { symbol: null },
    },
  };
}

export async function gatherInputs(order, { maxFills = Infinity, onProgress = () => {}, withQuotes = true, getTx = getTransactionSummary, getHistory = getSignatureHistory } = {}) {
  const fills = (order.trades ?? []).filter((t) => t.action === 'Fill');
  if (fills.length > maxFills) throw new TooLargeError(`This order has ${fills.length} fills. This server reads at most ${maxFills} per order (MAX_LIVE_FILLS), because each fill is one Solana RPC call. Nothing is shown for a partly read order.`);

  onProgress({ stage: 'history', done: 0, total: 1 });
  let sigHistory = null;
  try { sigHistory = await getHistory(order.orderKey); } catch { sigHistory = null; }

  const wanted = new Set([order.openTx, ...(order.closeTx ? [order.closeTx] : []), ...fills.map((t) => t.txId)]);
  for (const s of sigHistory?.signatures ?? []) if (s.err) wanted.add(s.signature);
  // One RPC call per transaction, in order. A transaction the RPC could not serve is retried once at the end;
  // if it still cannot be read the whole read stops, so a rate limit is never mistaken for a mismatch.
  const txs = {};
  let done = 0;
  let unread = [];
  for (const sig of wanted) {
    onProgress({ stage: 'transactions', done, total: wanted.size });
    try { txs[sig] = await getTx(sig); } catch { unread.push(sig); }
    done++;
  }
  if (unread.length) {
    onProgress({ stage: 'retry', done: 0, total: unread.length });
    const again = unread;
    unread = [];
    for (const sig of again) {
      try { txs[sig] = await getTx(sig); } catch { unread.push(sig); }
    }
  }
  if (unread.length) throw new ReadError(`The Solana RPC could not serve ${unread.length} of ${wanted.size} transactions (rate limit or outage). Nothing is shown for a partly read order. Try again, or set SOLANA_RPC_URL to a faster endpoint.`);

  onProgress({ stage: 'marks', done: 0, total: 2 });
  const { marks, tokens } = await gatherMarks(order, txs);
  onProgress({ stage: 'marks', done: 2, total: 2 });

  let quotes = null;
  if (withQuotes && fills.length) {
    onProgress({ stage: 'quotes', done: 0, total: 1 });
    try {
      const total = sumBig(fills.map((t) => t.rawInputAmount));
      const per = toBig(fills[0].rawInputAmount);
      const base = await getQuote(order.inputMint, order.outputMint, per);
      const sizes = { single: await getQuote(order.inputMint, order.outputMint, total) };
      for (const k of groupSizes(fills.length)) sizes[`every_${k}`] = await getQuote(order.inputMint, order.outputMint, per * BigInt(k));
      if (base) quotes = { takenAt: new Date().toISOString(), base, sizes };
    } catch { quotes = null; }
  }

  return {
    order,
    txs,
    sigHistory,
    marks,
    quotes,
    tokens,
    source: { readAt: new Date().toISOString(), rpc: new URL(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com').host },
  };
}
