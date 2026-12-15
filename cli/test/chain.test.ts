import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { withRetry } from '../src/chain.ts';

const noSleep = async () => {};

test('retries a transient error, then succeeds', async () => {
  let calls = 0;
  const v = await withRetry(
    async () => {
      if (++calls < 3) throw new Error('Account not found: G...');
      return 'ok';
    },
    /Account not found/,
    4,
    1,
    noSleep,
  );
  assert.equal(v, 'ok');
  assert.equal(calls, 3);
});

test('does not retry other errors, and stops after the last attempt', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new Error('bad signature'); }, /Account not found/, 4, 1, noSleep), /bad signature/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new Error('Account not found'); }, /Account not found/, 3, 1, noSleep), /Account not found/);
  assert.equal(calls, 3);
});
