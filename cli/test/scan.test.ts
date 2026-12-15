import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { scanArgs } from '../src/scan-command.ts';
import {
  EXECUTABLE_UPDATE_TOPIC,
  MainnetRpc,
  accountControl,
  cursorLedger,
  fetchJson,
  formatReport,
  parseUpgradeEvent,
  route,
  summarize,
  txShape,
  type AccountControl,
  type TxRecord,
} from '../src/scan.ts';

const G1 = 'GCZKFJOKSYBSBZ3MTS6EO6DLHQ3M3USZYHKAXER7UUV2KEHY4DQDYKX5';
const G2 = 'GCNCIT352L36RIXC2GZVFDO4H4E3PE6X4ABAD2DMCIB3WZZSJG3YOBRO';
const C1 = 'CDCXHEVRVWMRUHFLAPIINXTVD3BWHTZDOP4KFQZGSG72XKCNP2RVPQKU';
const C2 = 'CB6K6SNHVFUCZ573IIFQQVBCSTREGNSS4BIX4EAKEEGYIRFE7H3CUNCK';
const TIMELOCK = 'CB453X4DMC2ZFVHVUIFILXRTUZKIF6R7CHJBK2J3AZCB2R475S7IOH3H';
const noSleep = async () => {};

/** A local HTTP server that answers from a list of [status, body, headers]. */
async function fakeServer(replies: [number, unknown, Record<string, string>?][]) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push(`${req.method} ${req.url} ${body}`);
      const [status, payload, headers] = replies[Math.min(seen.length - 1, replies.length - 1)];
      res.writeHead(status, { 'content-type': 'application/json', ...(headers ?? {}) });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test('retries 429 with doubling back-off and honours Retry-After', async () => {
  const srv = await fakeServer([
    [429, {}],
    [429, {}, { 'retry-after': '7' }],
    [503, {}],
    [200, { ok: true }],
  ]);
  const waits: number[] = [];
  try {
    const r = await fetchJson(srv.url, undefined, { sleep: async (ms) => void waits.push(ms), backoffMs: 100 });
    assert.deepEqual(r, { ok: true });
    assert.equal(srv.seen.length, 4);
    assert.deepEqual(waits, [100, 7000, 400]);
  } finally {
    await srv.close();
  }
});

test('gives up after the last retry and says why', async () => {
  const srv = await fakeServer([[429, {}]]);
  try {
    await assert.rejects(fetchJson(srv.url, undefined, { sleep: noSleep, retries: 2 }), /gave up after 3 attempts \(HTTP 429\)/);
    assert.equal(srv.seen.length, 3);
  } finally {
    await srv.close();
  }
});

test('does not retry a client error; 404 is null', async () => {
  const bad = await fakeServer([[400, {}]]);
  const missing = await fakeServer([[404, {}]]);
  try {
    await assert.rejects(fetchJson(bad.url, undefined, { sleep: noSleep }), /HTTP 400/);
    assert.equal(bad.seen.length, 1);
    assert.equal(await fetchJson(missing.url, undefined, { sleep: noSleep }), null);
  } finally {
    await bad.close();
    await missing.close();
  }
});

test('JSON-RPC calls post the method and surface RPC errors', async () => {
  const srv = await fakeServer([
    [429, {}],
    [200, { jsonrpc: '2.0', id: 1, result: { latestLedger: 5 } }],
    [200, { jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'bad' } }],
  ]);
  try {
    const rpc = new MainnetRpc(srv.url, { sleep: noSleep });
    assert.deepEqual(await rpc.call('getHealth'), { latestLedger: 5 });
    assert.match(srv.seen[1], /^POST \/ .*"method":"getHealth"/);
    await assert.rejects(rpc.call('getEvents', {}), /getEvents: .*bad/);
  } finally {
    await srv.close();
  }
});

test('event topic and cursor decoding', () => {
  assert.equal(Buffer.from(EXECUTABLE_UPDATE_TOPIC, 'base64').subarray(8, 25).toString(), 'executable_update');
  assert.equal(cursorLedger('0283496484672897023-4294967295'), 66006668);
  const e = parseUpgradeEvent({
    contractId: C1,
    txHash: 'ab',
    ledger: 7,
    ledgerClosedAt: 't',
    topicJson: [{ symbol: 'executable_update' }, { vec: [{ symbol: 'Wasm' }, { bytes: 'aa' }] }, { vec: [{ symbol: 'Wasm' }, { bytes: 'bb' }] }],
  });
  assert.deepEqual(e, { contract: C1, txHash: 'ab', ledger: 7, closedAt: 't', from: 'aa', to: 'bb' });
});

const envelope = (entry: string, fn: string, auth: unknown[], feeBump = false, opSource: string | null = null) => {
  const tx = { source_account: G1, operations: [{ source_account: opSource, body: { invoke_host_function: { host_function: { invoke_contract: { contract_address: entry, function_name: fn, args: [] } }, auth } } }] };
  return feeBump ? { tx_fee_bump: { tx: { inner_tx: { tx: { tx } } } } } : { tx: { tx } };
};

test('reads entry contract and authorizers, including address_v2 credentials and fee bumps', () => {
  assert.deepEqual(txShape(envelope(C1, 'upgrade', [{ credentials: 'source_account' }])), { entry: C1, entryFunction: 'upgrade', authorizers: [G1] });
  assert.deepEqual(txShape(envelope(C1, 'upgrade', [{ credentials: 'source_account' }], false, G2)).authorizers, [G2]);
  assert.deepEqual(txShape(envelope(C1, 'upgrade', [{ credentials: { address_v2: { address: C1 } } }], true)).authorizers, [C1]);
  assert.deepEqual(txShape(envelope(C1, 'upgrade', [{ credentials: { address: { address: G2 } } }])).authorizers, [G2]);
  assert.deepEqual(txShape({ tx: { tx: { source_account: G1, operations: [{ body: { upload_contract_wasm: {} } }] } } }).entry, null);
});

test('account control: one key meeting the medium threshold', () => {
  assert.deepEqual(accountControl({ signers: [{ weight: 1 }], thresholds: { med_threshold: 0 } }), { singleKey: true, signers: 1, threshold: 1 });
  assert.equal(accountControl({ signers: [{ weight: 1 }, { weight: 1 }, { weight: 0 }], thresholds: { med_threshold: 2 } }).singleKey, false);
  assert.equal(accountControl({ signers: [{ weight: 2 }, { weight: 1 }], thresholds: { med_threshold: 2 } }).singleKey, true);
});

test('routes, first match wins', () => {
  const single: AccountControl = { singleKey: true, signers: 1, threshold: 1 };
  const multi: AccountControl = { singleKey: false, signers: 3, threshold: 2 };
  const acc = new Map<string, AccountControl | null>([[G1, single], [G2, multi]]);
  const up = new Set([C1]);
  assert.equal(route({ entry: TIMELOCK, entryFunction: 'execute', authorizers: [G1] }, up, acc), 'through another contract');
  assert.equal(route({ entry: C1, entryFunction: 'upgrade', authorizers: [] }, up, acc), 'no authorizer listed');
  assert.equal(route({ entry: C1, entryFunction: 'upgrade', authorizers: [C1] }, up, acc), 'contract account, direct call');
  assert.equal(route({ entry: C1, entryFunction: 'upgrade', authorizers: [G1] }, up, acc), 'single-key account, direct call');
  assert.equal(route({ entry: C1, entryFunction: 'upgrade', authorizers: [G1, G2] }, up, acc), 'multi-signature account, direct call');
  assert.equal(route({ entry: C1, entryFunction: 'upgrade', authorizers: [G2] }, up, new Map()), 'unknown');
  assert.equal(route(null, up, acc), 'unknown');
});

test('summary counts transactions, contracts and transitions', () => {
  const ev = (contract: string, txHash: string, from = 'aa', to = 'bb') => ({ contract, txHash, ledger: 1, closedAt: 't', from, to });
  const rec = (txHash: string, contracts: string[], authorizers: string[], r: TxRecord['route']): TxRecord => ({
    txHash, ledger: 1, closedAt: 't', contracts, entry: contracts[0], entryFunction: 'upgrade', authorizers, route: r,
  });
  const events = [ev(C1, 't1'), ev(C2, 't2'), ev(C1, 't3', 'bb', 'cc'), ev(TIMELOCK, 't4', 'xx', 'yy')];
  const records = [
    rec('t1', [C1], [G1], 'single-key account, direct call'),
    rec('t2', [C2], [C2], 'contract account, direct call'),
    rec('t3', [C1], [G1], 'single-key account, direct call'),
    rec('t4', [TIMELOCK], [G2], 'through another contract'),
  ];
  const s = summarize(events, records, { startLedger: 1, endLedger: 2, startTime: 'a', endTime: 'b' }, 'now');
  assert.equal(s.transactions, 4);
  assert.equal(s.contracts, 3);
  assert.deepEqual(s.byRoute['single-key account, direct call'], { transactions: 2, contracts: 1 });
  assert.equal(s.contractsUpgradedBySingleAccountOnly, 1);
  assert.equal(s.selfAuthorizedUpgrades, 1);
  assert.deepEqual(s.transitions, { distinct: 3, toMoreThanOneContract: 1, largest: 2 });
  const text = formatReport(s);
  assert.match(text, /\| single-key account, direct call \| 2 \(50\.0%\) \| 1 \|/);
  assert.match(text, /What it cannot see:/);
  assert.doesNotMatch(text, /unsafe contract|is unsafe|at risk|insecure/i);
  assert.ok(!text.includes(G1), 'the text report does not name accounts');
});

test('scan arguments: mainnet defaults, ledger numbers checked', () => {
  const a = scanArgs({}, {});
  assert.equal(a.rpcUrl, 'https://mainnet.sorobanrpc.com');
  assert.equal(a.out, 'scan-result.json');
  assert.equal(scanArgs({ 'start-ledger': '10' }, { AIRLOCK_SCAN_RPC_URL: 'http://x' }).startLedger, 10);
  assert.equal(scanArgs({}, { AIRLOCK_SCAN_RPC_URL: 'http://x' }).rpcUrl, 'http://x');
  assert.throws(() => scanArgs({ 'end-ledger': 'soon' }, {}), /ledger number/);
});
