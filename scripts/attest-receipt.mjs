import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { DEVNET_RPC_URL, PROGRAM_ID, fetchReceiptAttestation } from '../public/attestation.js';
import { buildReceipt } from '../src/domain/receipt.js';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const sha256 = (value) => createHash('sha256').update(value).digest();

function decodeBase58(key) {
  if (typeof key !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(key)) throw new Error('Invalid public key or blockhash');
  let value = 0n;
  for (const char of key) value = value * 58n + BigInt(BASE58.indexOf(char));
  const hex = value === 0n ? '' : value.toString(16);
  const bytes = Buffer.concat([Buffer.alloc(key.match(/^1*/)[0].length), Buffer.from(hex.padStart(hex.length + (hex.length % 2), '0'), 'hex')]);
  if (bytes.length !== 32) throw new Error('Invalid public key or blockhash length');
  return bytes;
}

async function rpc(url, method, params) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  } catch {
    throw new Error(`${method}: unable to reach RPC`);
  }
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
  const { error, result } = await response.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
}

async function main() {
  const { values: args } = parseArgs({ options: {
    rpc: { type: 'string', default: DEVNET_RPC_URL },
    keypair: { type: 'string' },
    order: { type: 'string' },
    help: { type: 'boolean' },
  } });
  if (args.help) {
    console.log('Usage: node scripts/attest-receipt.mjs --rpc URL --keypair PATH --order RECORDED_ORDER_PUBKEY');
    return;
  }
  if (!args.keypair || !args.order) throw new Error('Supply --keypair and --order; see --help');
  let endpoint;
  try { endpoint = new URL(args.rpc); } catch { throw new Error('Invalid --rpc URL'); }
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('Invalid --rpc URL');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  const orderKey = decodeBase58(args.order);
  const inputs = JSON.parse(readFileSync(new URL(`../data/sample/${args.order}.json`, import.meta.url), 'utf8'));
  const receipt = buildReceipt(inputs);
  const order = inputs.order;
  const single = receipt.comparison.cadences?.find((row) => row.id === 'single');
  if (order.orderKey !== args.order || receipt.state !== 'receipt' || !Number.isFinite(single?.vsOrderedPct)) {
    throw new Error('The recorded order has no complete reconciled price comparison');
  }
  const genesis = await rpc(args.rpc, 'getGenesisHash', []);
  if (genesis === MAINNET_GENESIS || (!local && genesis !== DEVNET_GENESIS)) {
    throw new Error('Use a local validator or Devnet, never Mainnet');
  }

  const keypair = JSON.parse(readFileSync(args.keypair, 'utf8'));
  if (!Array.isArray(keypair) || keypair.length !== 64 || !keypair.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) {
    throw new Error('Expected a 64-byte Solana CLI keypair');
  }
  const seed = Buffer.from(keypair.slice(0, 32));
  const signer = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der', type: 'pkcs8',
  });
  seed.fill(0);
  const signerBytes = createPublicKey(signer).export({ format: 'der', type: 'spki' }).subarray(-32);
  if (!signerBytes.equals(Buffer.from(keypair.slice(32)))) throw new Error('Mismatched keypair');
  const attestor = execFileSync('solana-keygen', ['pubkey', args.keypair], { encoding: 'utf8' }).trim();
  const { address: pda } = JSON.parse(execFileSync('solana', [
    'find-program-derived-address', '--keypair', args.keypair, '--output', 'json', PROGRAM_ID,
    'string:receipt', `pubkey:${args.order}`, `pubkey:${attestor}`,
  ], { encoding: 'utf8' }));
  const { value: { blockhash, lastValidBlockHeight } } = await rpc(args.rpc, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);

  const receiptHash = sha256(JSON.stringify(receipt));
  const totalIn = BigInt(order.rawInUsed);
  const totalOut = BigInt(order.rawOutReceived);
  const fills = receipt.summary.fillCount;
  const delta = Math.round(single.vsOrderedPct * 100);
  const marksAt = BigInt(Math.floor(Math.min(inputs.marks.input.series.at(-1)[0], inputs.marks.output.series.at(-1)[0]) / 1000));
  const data = Buffer.alloc(104);
  sha256('global:attest_receipt').copy(data, 0, 0, 8);
  orderKey.copy(data, 8);
  receiptHash.copy(data, 40);
  data.writeUInt32LE(fills, 72);
  data.writeBigUInt64LE(totalIn, 76);
  data.writeBigUInt64LE(totalOut, 84);
  data.writeInt32LE(delta, 92);
  data.writeBigInt64LE(marksAt, 96);

  const message = Buffer.concat([
    Buffer.from([1, 0, 2, 4]), // one writable signer, two read-only non-signers, four account keys
    signerBytes, decodeBase58(pda), Buffer.alloc(32), decodeBase58(PROGRAM_ID),
    decodeBase58(blockhash),
    Buffer.from([1, 3, 3, 1, 0, 2, data.length]), // one instruction: program index, account indices, data length
    data,
  ]);
  const transaction = Buffer.concat([Buffer.from([1]), sign(null, message, signer), message]);
  const signature = await rpc(args.rpc, 'sendTransaction', [transaction.toString('base64'), {
    encoding: 'base64', preflightCommitment: 'confirmed',
  }]);
  console.log(`Submitted: ${signature}`);

  for (let attempt = 0; attempt < 60; attempt++) {
    const { value: [status] } = await rpc(args.rpc, 'getSignatureStatuses', [[signature]]);
    if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') {
      const account = await fetchReceiptAttestation(args.order, attestor, args.rpc);
      if (account?.address !== pda || account.receiptHash !== receiptHash.toString('hex') ||
          account.fillsCount !== fills || account.totalInAmount !== totalIn || account.totalOutAmount !== totalOut ||
          account.lumpSumDeltaBps !== delta || account.coingeckoTimestamp !== marksAt) {
        throw new Error('Confirmed transaction does not match the expected attestation');
      }
      console.log(JSON.stringify({ signature, slot: status.slot, orderWallet: order.userPubkey, inputMint: order.inputMint,
        outputMint: order.outputMint, attestation: account }, (_, value) => typeof value === 'bigint' ? String(value) : value, 2));
      return;
    }
    if (await rpc(args.rpc, 'getBlockHeight', [{ commitment: 'confirmed' }]) > lastValidBlockHeight) break;
    await delay(1000);
  }
  throw new Error('Transaction did not confirm; check the submitted signature before retrying');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
