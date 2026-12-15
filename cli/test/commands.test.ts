import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { networkFromEnv } from '../src/config.ts';
import { UsageError, describeProposal, flag, parseCallStyle, parseId, parseTargets, proposeArgs } from '../src/commands.ts';

const VAULT = 'CB6K6SNHVFUCZ573IIFQQVBCSTREGNSS4BIX4EAKEEGYIRFE7H3CUNCK';
const GATE = 'CB453X4DMC2ZFVHVUIFILXRTUZKIF6R7CHJBK2J3AZCB2R475S7IOH3H';
const ACCOUNT = 'GCNCIT352L36RIXC2GZVFDO4H4E3PE6X4ABAD2DMCIB3WZZSJG3YOBRO';
const HASH = '7dd12bd794d15dde205c72f6cc9ed13ad4efcd6b7f095e3cba803478e4b603a4';

test('flags fall back to environment variables', () => {
  assert.equal(flag({}, 'gate', 'AIRLOCK_GATE', { AIRLOCK_GATE: GATE }), GATE);
  assert.equal(flag({ gate: VAULT }, 'gate', 'AIRLOCK_GATE', { AIRLOCK_GATE: GATE }), VAULT);
  assert.throws(() => flag({}, 'gate', 'AIRLOCK_GATE', {}), /missing --gate \(or AIRLOCK_GATE\)/);
  assert.throws(() => flag({ id: true }, 'id'), UsageError);
});

test('targets must be contract addresses', () => {
  assert.deepEqual(parseTargets(` ${VAULT} ,${GATE}`), [VAULT, GATE]);
  assert.throws(() => parseTargets(ACCOUNT), /not a contract address/);
  assert.throws(() => parseTargets(','), /empty/);
});

test('proposal ids are whole numbers', () => {
  assert.equal(parseId('12'), 12n);
  assert.throws(() => parseId('-1'), UsageError);
  assert.throws(() => parseId('1.5'), UsageError);
});

test('operator selects the two-argument upgrade call', () => {
  assert.deepEqual(parseCallStyle(undefined), { kind: 'plain' });
  assert.deepEqual(parseCallStyle(GATE), { kind: 'operator', address: GATE });
  assert.deepEqual(parseCallStyle(ACCOUNT), { kind: 'operator', address: ACCOUNT });
  assert.throws(() => parseCallStyle('nobody'), /not an address/);
  assert.throws(() => parseCallStyle(true), /needs an address/);
});

test('propose arguments are checked before anything is sent', () => {
  const ok = proposeArgs({ targets: VAULT, 'wasm-hash': HASH.toUpperCase(), delay: '60', checks: 'get=same' });
  assert.equal(ok.wasmHash, HASH);
  assert.equal(ok.delaySeconds, 60);
  assert.equal(ok.checks.length, 1);
  assert.throws(() => proposeArgs({ targets: VAULT, 'wasm-hash': 'abc', delay: '60' }), /64 hex/);
  assert.throws(() => proposeArgs({ targets: VAULT, 'wasm-hash': HASH, delay: 'soon' }), /seconds/);
  assert.throws(() => proposeArgs({ targets: VAULT, 'wasm-hash': HASH, delay: '60', checks: 'get=maybe' }), UsageError);
});

test('only testnet is accepted', () => {
  assert.equal(networkFromEnv({}).passphrase, 'Test SDF Network ; September 2015');
  assert.throws(
    () => networkFromEnv({ STELLAR_NETWORK_PASSPHRASE: 'Public Global Stellar Network ; September 2015' }),
    /only testnet/,
  );
});

test('a proposal reads as plain text', () => {
  const text = describeProposal(
    3n,
    {
      targets: [VAULT],
      newWasmHash: HASH,
      checks: [[{ func: 'get', rule: 'Same' }]],
      callStyle: { kind: 'plain' },
      eta: 1_797_355_278n,
      status: { kind: 'pending' },
    },
    new Date(0),
  );
  assert.match(text, /^proposal 3: pending, can launch from 2026-/);
  assert.match(text, /1\. CB6K.*checks: get Same/);
});
