// Jupiter Recurring API (order history) and Swap API (indicative quotes). Keyless by default.

import { getJson } from './http.js';

const base = () => (process.env.JUPITER_API_KEY ? 'https://api.jup.ag' : 'https://lite-api.jup.ag');
const headers = () => (process.env.JUPITER_API_KEY ? { 'x-api-key': process.env.JUPITER_API_KEY } : {});

export async function getRecurringOrders(wallet, orderStatus = 'history') {
  const orders = [];
  let page = 1;
  let totalPages = 1;
  do {
    const url = `${base()}/recurring/v1/getRecurringOrders?user=${wallet}&orderStatus=${orderStatus}&recurringType=time&page=${page}&includeFailedTx=true`;
    const { status, json } = await getJson(url, { headers: headers(), minIntervalMs: 400 });
    if (status !== 200 || !json || !Array.isArray(json.time)) throw new Error(`Jupiter Recurring API answered HTTP ${status}`);
    orders.push(...json.time);
    totalPages = json.totalPages ?? 1;
    page++;
  } while (page <= totalPages && page <= 10);
  return orders;
}

export async function getQuote(inputMint, outputMint, rawAmount) {
  const url = `${base()}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${rawAmount}&slippageBps=50`;
  const { status, json } = await getJson(url, { headers: headers(), minIntervalMs: 400 });
  if (status !== 200 || !json?.outAmount) return null;
  return { inAmount: json.inAmount, outAmount: json.outAmount, priceImpactPct: json.priceImpactPct ?? null };
}
