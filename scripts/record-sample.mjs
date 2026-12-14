// Records real mainnet data for the no-wallet sample. Usage: node scripts/record-sample.mjs <wallet>[:orderKeyPrefix,...] ...
// Writes data/sample/<orderKey>.json (raw inputs, not results) and data/sample/index.json.

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { getRecurringOrders } from '../src/adapters/jupiter.js';
import { gatherInputs } from '../src/pipeline.js';

const dir = new URL('../data/sample/', import.meta.url);
await mkdir(dir, { recursive: true });
const indexPath = new URL('index.json', dir);
const index = existsSync(indexPath) ? JSON.parse(await readFile(indexPath, 'utf8')) : { orders: [] };

for (const arg of process.argv.slice(2)) {
  const [wallet, only] = arg.split(':');
  const prefixes = only ? only.split(',') : null;
  const orders = await getRecurringOrders(wallet, 'history');
  for (const order of orders) {
    if (prefixes && !prefixes.some((p) => order.orderKey.startsWith(p))) continue;
    const file = new URL(`${order.orderKey}.json`, dir);
    if (existsSync(file)) { console.log('have', order.orderKey); continue; }
    console.log('recording', order.orderKey, order.trades.length, 'fills');
    const inputs = await gatherInputs(order, { onProgress: (p) => p.stage === 'transactions' && p.done % 25 === 0 && console.log('  tx', p.done, '/', p.total) });
    inputs.source.recordedAt = inputs.source.readAt;
    await writeFile(file, JSON.stringify(inputs));
    if (!index.orders.includes(order.orderKey)) index.orders.push(order.orderKey);
    await writeFile(indexPath, JSON.stringify(index, null, 2));
  }
}
console.log('done', index.orders.length);
