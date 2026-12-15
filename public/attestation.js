export const PROGRAM_ID = '3C89nsHDZRJoWEdBsfpCydkCsdb5sFxbWtmX5wFfYezU';
export const DEVNET_RPC_URL = 'https://api.devnet.solana.com';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ACCOUNT_SIZE = 145;
const DISCRIMINATOR = 'f5836b9f519fcf76';
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

function base58(bytes) {
  let value = BigInt(`0x${hex(bytes)}`);
  let encoded = '';
  while (value > 0n) {
    encoded = BASE58[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  const nonzero = bytes.findIndex((byte) => byte !== 0);
  return '1'.repeat(nonzero < 0 ? bytes.length : nonzero) + encoded;
}

export function decodeReceiptAttestation(bytes) {
  if (bytes.byteLength !== ACCOUNT_SIZE || hex(bytes.subarray(0, 8)) !== DISCRIMINATOR) {
    throw new Error('Invalid ReceiptAttestation account data');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    order: base58(bytes.subarray(8, 40)),
    attestor: base58(bytes.subarray(40, 72)),
    receiptHash: hex(bytes.subarray(72, 104)),
    fillsCount: view.getUint32(104, true),
    totalInAmount: view.getBigUint64(108, true),
    totalOutAmount: view.getBigUint64(116, true),
    lumpSumDeltaBps: view.getInt32(124, true),
    coingeckoTimestamp: view.getBigInt64(128, true),
    attestedAt: view.getBigInt64(136, true),
    bump: view.getUint8(144),
  };
}

export async function fetchReceiptAttestation(orderPubkey, attestorPubkey, rpcUrl = DEVNET_RPC_URL) {
  if (!PUBKEY.test(orderPubkey) || !PUBKEY.test(attestorPubkey)) throw new Error('Invalid order or attestor');
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'getProgramAccounts',
      params: [PROGRAM_ID, {
        commitment: 'confirmed',
        encoding: 'base64',
        filters: [
          { dataSize: ACCOUNT_SIZE },
          { memcmp: { offset: 8, bytes: orderPubkey } },
          { memcmp: { offset: 40, bytes: attestorPubkey } },
        ],
      }],
    }),
  });
  if (!response.ok) throw new Error('Attestation RPC request failed');
  const { result, error } = await response.json();
  if (error || !Array.isArray(result) || result.length > 1) throw new Error('Invalid attestation RPC response');
  if (!result.length) return null;
  const { pubkey, account } = result[0];
  if (!PUBKEY.test(pubkey) || account?.owner !== PROGRAM_ID || account.data?.[1] !== 'base64') {
    throw new Error('Invalid attestation account');
  }
  const receipt = decodeReceiptAttestation(Uint8Array.from(atob(account.data[0]), (char) => char.charCodeAt(0)));
  if (receipt.order !== orderPubkey || receipt.attestor !== attestorPubkey) throw new Error('Unexpected attestation');
  return { address: pubkey, ...receipt };
}

export async function mountAttestationBadge(container, receipt) {
  const { orderKey, wallet } = receipt.summary;
  const doc = container.ownerDocument;
  const section = doc.createElement('section');
  section.className = 'paper receipt-attestation';
  const title = doc.createElement('h2');
  title.textContent = 'On-chain attestation';
  const network = doc.createElement('span');
  network.className = 'attestation-network';
  network.textContent = 'Devnet';
  title.append(' ', network);
  const note = doc.createElement('p');
  note.className = 'muted';
  note.textContent = 'The Jupiter + CoinGecko audit is off-chain. Devnet stores a signed receipt hash and summary; it does not verify the audit or Jupiter order ownership.';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = 'Checking Devnet for an attestation from the order wallet…';
  section.append(title, note, status);
  container.insertBefore(section, container.children[1] ?? null);

  try {
    const attestation = await fetchReceiptAttestation(orderKey, wallet);
    if (!attestation) {
      status.textContent = 'Not anchored on Devnet yet. No attestation from this order wallet was found.';
      return;
    }
    status.textContent = 'Attestation from the order wallet: ';
    const link = doc.createElement('a');
    link.href = `https://solscan.io/account/${attestation.address}?cluster=devnet`;
    link.textContent = 'View attestation account on Solscan';
    status.append(link);
    const details = doc.createElement('p');
    details.className = 'r-meta';
    const time = new Date(Number(attestation.attestedAt) * 1000).toISOString();
    details.textContent = `Receipt SHA-256: ${attestation.receiptHash} · Attested at: ${time} · Attestor: ${attestation.attestor}`;
    section.append(details);
  } catch {
    status.textContent = 'Devnet attestation could not be checked. The off-chain audit is unchanged.';
  }
}
