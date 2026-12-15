import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeReceiptAttestation, fetchReceiptAttestation, PROGRAM_ID } from '../public/attestation.js';

const bytes = Buffer.from('9YNrn1Gfz3ZZJmoII4wlA0+4tt7wuRAfbqLqDC5RiLEKgjac+CU32D/AgCjRSJJp4mEVGX52ASaNuP6SV5fKxyPbFsKru2ik3ZQUXpoV0TewZRFLGnz/sUJruuN+71B9ZY3ukIhAqxYCAAAAAGXNHQAAAADxzy1BAQAAAOj+//8gk8RpAAAAAH2oIWsAAAAA/w==', 'base64');
const expected = {
  order: '711G1cR1HmvjTzFidvox8qL1PKGbm8vPYYDRWK4ufrNb',
  attestor: '5Hrw9FFZeztoun1GQy9A1z5YZJ4ATr4ADt591XyR2wyu',
  receiptHash: 'dd94145e9a15d137b065114b1a7cffb1426bbae37eef507d658dee908840ab16',
  fillsCount: 2,
  totalInAmount: 500000000n,
  totalOutAmount: 5388488689n,
  lumpSumDeltaBps: -280,
  coingeckoTimestamp: 1774490400n,
  attestedAt: 1797367933n,
  bump: 255,
};
const address = 'EXLvATQEUiCD9r53hgT8RL16wsBaupbhqMkWy1AfpU9U';

test('decodes the Anchor account returned by the mainnet fork', () => {
  assert.deepEqual(decodeReceiptAttestation(bytes), expected);
});

test('rejects a truncated account and an account of the wrong type', () => {
  assert.throws(() => decodeReceiptAttestation(bytes.subarray(1)), /Invalid ReceiptAttestation/);
  assert.throws(() => decodeReceiptAttestation(Buffer.alloc(bytes.length)), /Invalid ReceiptAttestation/);
});

test('queries by order and attestor and returns the decoded account', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://localhost:8899');
    const request = JSON.parse(options.body);
    assert.equal(request.method, 'getProgramAccounts');
    assert.equal(request.params[0], PROGRAM_ID);
    assert.deepEqual(request.params[1].filters, [
      { dataSize: 145 },
      { memcmp: { offset: 8, bytes: expected.order } },
      { memcmp: { offset: 40, bytes: expected.attestor } },
    ]);
    return Response.json({ result: [{
      pubkey: address, account: { owner: PROGRAM_ID, data: [bytes.toString('base64'), 'base64'] },
    }] });
  });
  assert.deepEqual(await fetchReceiptAttestation(expected.order, expected.attestor, 'http://localhost:8899'), { address, ...expected });
});

test('distinguishes no attestation from RPC failure', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ result: [] }));
  assert.equal(await fetchReceiptAttestation(expected.order, expected.attestor), null);
  fetch.mock.mockImplementation(async () => Response.json({ error: { code: -32005 } }));
  await assert.rejects(fetchReceiptAttestation(expected.order, expected.attestor), /Invalid attestation RPC response/);
});
