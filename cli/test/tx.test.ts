import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  MIN_DRILL_RESOURCE_FEE,
  TX_MAX_WRITE_BYTES,
  WRITE_BYTES_PER_RW_ENTRY,
  drillResourcePlan,
  adminUpgraderLaunchAuth,
  sourceAccountUpgradeAuth,
} from '../src/tx.ts';

const TARGET = 'CAMO2GJCV6N6SCNVYT2YHK3PCC2NKI5DU6XHT4Q6PGM2EGQD4N6PODDB';

test('drill write bytes are raised above the simulated zero', () => {
  const plan = drillResourcePlan({ writeBytes: 0, resourceFee: 8_806n, readWriteEntries: 1 });
  assert.equal(plan.writeBytes, WRITE_BYTES_PER_RW_ENTRY);
  assert.ok(plan.writeBytes >= 140, 'must cover the 140 bytes measured on testnet');
});

test('write bytes scale with read-write entries and stop at the network limit', () => {
  assert.equal(drillResourcePlan({ writeBytes: 0, resourceFee: 1n, readWriteEntries: 42 }).writeBytes, 42 * WRITE_BYTES_PER_RW_ENTRY);
  assert.equal(drillResourcePlan({ writeBytes: 0, resourceFee: 1n, readWriteEntries: 1_000 }).writeBytes, TX_MAX_WRITE_BYTES);
});

test('a larger simulated write size is kept', () => {
  assert.equal(drillResourcePlan({ writeBytes: 5_000, resourceFee: 1n, readWriteEntries: 1 }).writeBytes, 5_000);
});

test('resource fee is max(3x simulated, floor)', () => {
  assert.equal(drillResourcePlan({ writeBytes: 0, resourceFee: 8_806n, readWriteEntries: 1 }).resourceFee, MIN_DRILL_RESOURCE_FEE);
  assert.equal(drillResourcePlan({ writeBytes: 0, resourceFee: 1_000_000n, readWriteEntries: 1 }).resourceFee, 3_000_000n);
});

test('bad read-write entry counts are rejected', () => {
  assert.throws(() => drillResourcePlan({ writeBytes: 0, resourceFee: 1n, readWriteEntries: -1 }), RangeError);
  assert.throws(() => drillResourcePlan({ writeBytes: 0, resourceFee: 1n, readWriteEntries: 1.5 }), RangeError);
});

test('source-account auth entries match what the network accepted on testnet', () => {
  const hash = Buffer.alloc(32, 1);
  const entries = sourceAccountUpgradeAuth(TARGET, [nativeToScVal(hash)], 3);
  assert.equal(entries.length, 3);
  const json = JSON.parse(JSON.stringify(xdr.SorobanAuthorizationEntry.fromXDR(entries[0].toXDR('base64'), 'base64')));
  assert.deepEqual(json, {
    credentials: 'source_account',
    root_invocation: {
      function: { contract_fn: { contract_address: TARGET, function_name: 'upgrade', args: [{ bytes: hash.toString('hex') }] } },
      sub_invocations: [],
    },
  });
});

test('auth entry count must be positive', () => {
  assert.throws(() => sourceAccountUpgradeAuth(TARGET, [], 0), RangeError);
});

test('signer mode nests the upgrade calls under the admin launch entry', () => {
  const gate = 'CB453X4DMC2ZFVHVUIFILXRTUZKIF6R7CHJBK2J3AZCB2R475S7IOH3H';
  const args = [nativeToScVal(7n, { type: 'u64' })];
  const upgrade = [xdr.ScVal.scvBytes(Buffer.alloc(32, 1))];
  const entry = adminUpgraderLaunchAuth(gate, args, [TARGET, TARGET], upgrade, 3);
  const tree = JSON.parse(JSON.stringify(entry.rootInvocation, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
  assert.equal(tree.function.contract_fn.function_name, 'launch');
  assert.equal(tree.function.contract_fn.contract_address, gate);
  assert.equal(tree.sub_invocations.length, 6);
  assert.equal(tree.sub_invocations[0].function.contract_fn.function_name, 'upgrade');
  assert.equal(tree.sub_invocations[0].function.contract_fn.contract_address, TARGET);
  assert.equal(entry.credentials.constructor.name, 'SorobanCredentialsSourceAccount');
  assert.throws(() => adminUpgraderLaunchAuth(gate, args, [TARGET], upgrade, 0), RangeError);
});