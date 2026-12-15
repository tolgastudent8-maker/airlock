import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  decodeFail,
  decodeProposal,
  encodeCallStyle,
  encodeCheck,
  encodeChecks,
  explainVerdict,
  parseChecks,
  upgradeArgs,
} from '../src/scval.ts';

const GATE = 'CB453X4DMC2ZFVHVUIFILXRTUZKIF6R7CHJBK2J3AZCB2R475S7IOH3H';
const VAULT = 'CB6K6SNHVFUCZ573IIFQQVBCSTREGNSS4BIX4EAKEEGYIRFE7H3CUNCK';
const HASH = '7dd12bd794d15dde205c72f6cc9ed13ad4efcd6b7f095e3cba803478e4b603a4';

test('parses a check list', () => {
  assert.deepEqual(parseChecks('get=same,version=becomes:u32:2,owner=succeeds'), [
    { func: 'get', rule: { kind: 'same' } },
    { func: 'version', rule: { kind: 'becomes', type: 'u32', value: '2' } },
    { func: 'owner', rule: { kind: 'succeeds' } },
  ]);
  assert.deepEqual(parseChecks(''), []);
});

test('rejects malformed checks with a reason', () => {
  assert.throws(() => parseChecks('get'), /<function>=<rule>/);
  assert.throws(() => parseChecks('get=equal'), /rule must be/);
  assert.throws(() => parseChecks('get=becomes:u32'), /becomes:</);
  assert.throws(() => parseChecks('get=becomes:u32:two'), /not an integer/);
  assert.throws(() => parseChecks('get=becomes:float:1'), /becomes:</);
  assert.throws(() => parseChecks('bad-name=same'), /not a contract function name/);
});

test('a check encodes as the contract struct: sorted map keys, enum as vec', () => {
  const v = scValToNative(encodeCheck({ func: 'get', rule: { kind: 'same' } }));
  assert.deepEqual(v, { args: [], func: 'get', rule: ['Same'] });
});

test('Becomes carries the XDR of the expected value', () => {
  const v = encodeCheck({ func: 'version', rule: { kind: 'becomes', type: 'u32', value: '2' } });
  const rule = scValToNative(v).rule as [string, Uint8Array];
  assert.equal(rule[0], 'Becomes');
  // ScVal u32 discriminant 3, value 2: the same bytes the Rust test builds with `2u32.to_xdr(&e)`.
  assert.equal(Buffer.from(rule[1]).toString('hex'), '0000000300000002');
});

test('the same check list is given to every target', () => {
  const v = scValToNative(encodeChecks(parseChecks('get=same'), 3)) as unknown[][];
  assert.equal(v.length, 3);
  assert.deepEqual(v[2], [{ args: [], func: 'get', rule: ['Same'] }]);
});

test('call styles and upgrade arguments', () => {
  assert.deepEqual(scValToNative(encodeCallStyle({ kind: 'plain' })), ['Plain']);
  assert.deepEqual(scValToNative(encodeCallStyle({ kind: 'operator', address: GATE })), ['WithOperator', GATE]);
  assert.equal(upgradeArgs(HASH, { kind: 'plain' }).length, 1);
  assert.equal(upgradeArgs(HASH, { kind: 'operator', address: GATE }).length, 2);
  assert.throws(() => upgradeArgs('abc', { kind: 'plain' }), /32-byte hex/);
});

test('fail codes decode to positions', () => {
  assert.deepEqual(decodeFail(102998), { target: 29, check: 98 });
  assert.deepEqual(decodeFail(100001), { target: 0, check: 1 });
  assert.equal(decodeFail(1), null);
});

test('verdicts read as sentences, positions from 1', () => {
  const p = { targets: [VAULT], checks: [[{ func: 'get', rule: 'Same' }]] };
  assert.match(explainVerdict(1), /^PASS/);
  assert.match(explainVerdict(100000, p), /target 1 \(CB6K…UNCK\), check 1 \(get Same\)/);
  assert.match(explainVerdict(100099, p), /could not be upgraded again/);
  assert.match(explainVerdict(100098, p), /refused the upgrade/);
  assert.match(explainVerdict(2), /did not return a verdict/);
});

test('decodes a proposal returned by the Gate', () => {
  const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v });
  const proposal = xdr.ScVal.scvMap([
    entry('call_style', encodeCallStyle({ kind: 'plain' })),
    entry('checks', encodeChecks(parseChecks('get=same,version=becomes:u32:2'), 1)),
    entry('eta', xdr.ScVal.scvU64(1_797_355_278n)),
    entry('new_wasm_hash', xdr.ScVal.scvBytes(Buffer.from(HASH, 'hex'))),
    entry('status', xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Failed'), xdr.ScVal.scvU32(100000)])),
    entry('targets', xdr.ScVal.scvVec([])),
  ]);
  const p = decodeProposal(proposal);
  assert.equal(p.newWasmHash, HASH);
  assert.equal(p.eta, 1_797_355_278n);
  assert.deepEqual(p.status, { kind: 'failed', code: 100000 });
  assert.deepEqual(p.checks[0].map((c) => `${c.func} ${c.rule}`), ['get Same', 'version Becomes(2)']);
});
