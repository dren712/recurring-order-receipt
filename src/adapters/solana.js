// Solana mainnet JSON-RPC, read-only. Turns a transaction into the small summary the domain layer checks.

import { getJson } from './http.js';

const RPC_URL = () => process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const INTERVAL = () => Number(process.env.SOLANA_RPC_INTERVAL_MS || 280);

async function rpc(method, params) {
  const { json, status } = await getJson(RPC_URL(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    minIntervalMs: INTERVAL(),
    retries: 5,
    timeoutMs: 30000,
  });
  if (!json || json.error) throw new Error(`Solana RPC ${method} failed: ${json?.error?.message ?? `HTTP ${status}`}`);
  return json.result;
}

export function summarizeTx(signature, raw) {
  if (!raw) return null;
  const meta = raw.meta;
  const keys = raw.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
  const lamports = [];
  keys.forEach((account, i) => {
    const delta = BigInt(meta.postBalances[i]) - BigInt(meta.preBalances[i]);
    if (delta !== 0n) lamports.push({ account, delta: delta.toString() });
  });
  const byIndex = new Map();
  for (const b of meta.preTokenBalances ?? []) byIndex.set(b.accountIndex, { owner: b.owner, mint: b.mint, pre: BigInt(b.uiTokenAmount.amount), post: 0n });
  for (const b of meta.postTokenBalances ?? []) {
    const e = byIndex.get(b.accountIndex) ?? { owner: b.owner, mint: b.mint, pre: 0n, post: 0n };
    e.post = BigInt(b.uiTokenAmount.amount);
    byIndex.set(b.accountIndex, e);
  }
  const tokens = [];
  for (const [i, e] of byIndex) {
    if (e.post !== e.pre) tokens.push({ account: keys[i], owner: e.owner, mint: e.mint, delta: (e.post - e.pre).toString() });
  }
  const logs = meta.logMessages ?? [];
  const failLine = logs.find((l) => / failed: /.test(l));
  return {
    signature,
    slot: raw.slot,
    blockTime: raw.blockTime,
    err: meta.err ?? null,
    errorText: meta.err ? (failLine ? failLine.replace(/^Program \w+ failed: /, '') : JSON.stringify(meta.err)) : null,
    fee: meta.fee,
    payer: keys[0],
    accounts: keys,
    lamports,
    tokens,
    instructions: logs.filter((l) => l.includes('Instruction: ')).map((l) => l.split('Instruction: ')[1]),
  };
}

export async function getTransactionSummary(signature) {
  const raw = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized' }]);
  return summarizeTx(signature, raw);
}

// Full signature history of one account, newest first, up to `max` entries.
export async function getSignatureHistory(address, max = 3000) {
  const signatures = [];
  let before;
  for (;;) {
    const page = await rpc('getSignaturesForAddress', [address, { limit: 1000, ...(before ? { before } : {}) }]);
    for (const s of page) signatures.push({ signature: s.signature, err: s.err ?? null, blockTime: s.blockTime });
    if (page.length < 1000) return { signatures, truncated: false };
    if (signatures.length >= max) return { signatures, truncated: true };
    before = page[page.length - 1].signature;
  }
}

export function isValidAddress(s) {
  return typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
}
