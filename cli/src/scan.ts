// `airlock scan`: a read-only report of contract upgrades on Stellar mainnet.
//
// For every `executable_update` system event in a ledger window it finds the
// transaction, how the upgrade call reached the contract (directly, or through
// another contract), and who authorized it. For an authorizing account it reads
// the signers and thresholds from Horizon to see whether one key is enough.
//
// It only reads: no keys, no signing, no transactions. It reports counts. It does
// not judge any contract or account as safe or unsafe.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export const MAINNET_RPC = 'https://mainnet.sorobanrpc.com';
export const MAINNET_HORIZON = 'https://horizon.stellar.org';

/** Base64 XDR of the ScVal symbol `executable_update`, the system event's first topic. */
export const EXECUTABLE_UPDATE_TOPIC = Buffer.concat([
  Buffer.from([0, 0, 0, 15, 0, 0, 0, 17]),
  Buffer.from('executable_update'),
  Buffer.alloc(3),
]).toString('base64');

// ---------------------------------------------------------------- HTTP with retries

export interface HttpOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  /** First back-off in ms; doubles on every retry. */
  backoffMs?: number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * GET or POST JSON. Retries on HTTP 429, 5xx and network errors with doubling
 * back-off, honouring `Retry-After` (seconds) when the server sends it. Returns
 * `null` on 404. Throws after the last retry.
 */
export async function fetchJson(url: string, init: RequestInit | undefined, opts: HttpOptions = {}): Promise<Json | null> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? realSleep;
  const retries = opts.retries ?? 6;
  let backoff = opts.backoffMs ?? 1000;
  let last = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    let retryAfterMs = 0;
    try {
      const res = await doFetch(url, init);
      if (res.status === 404) return null;
      if (res.ok) return await res.json();
      last = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) throw new Error(`${url}: ${last}`);
      const ra = Number(res.headers.get('retry-after'));
      if (Number.isFinite(ra) && ra > 0) retryAfterMs = ra * 1000;
    } catch (err) {
      if ((err as Error).message.startsWith(`${url}: HTTP`)) throw err;
      last = (err as Error).message;
    }
    if (attempt === retries) break;
    await sleep(Math.max(backoff, retryAfterMs));
    backoff *= 2;
  }
  throw new Error(`${url}: gave up after ${retries + 1} attempts (${last})`);
}

export class MainnetRpc {
  url: string;
  opts: HttpOptions;
  constructor(url: string, opts: HttpOptions = {}) {
    this.url = url;
    this.opts = opts;
  }
  async call(method: string, params?: Json): Promise<Json> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
    const reply = await fetchJson(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body }, this.opts);
    if (!reply || reply.error) throw new Error(`${method}: ${reply ? JSON.stringify(reply.error) : 'no reply'}`);
    return reply.result;
  }
}

// ---------------------------------------------------------------- reading the chain

export interface UpgradeEvent {
  contract: string;
  txHash: string;
  ledger: number;
  closedAt: string;
  from: string; // wasm hash, or "stellar_asset" / "none"
  to: string;
}

function executable(topic: Json): string {
  if (!topic || typeof topic !== 'object') return 'none';
  const v = topic.vec;
  if (Array.isArray(v) && v[0]?.symbol === 'Wasm' && typeof v[1]?.bytes === 'string') return v[1].bytes;
  if (Array.isArray(v) && v[0]?.symbol) return String(v[0].symbol).toLowerCase();
  return 'none';
}

export function parseUpgradeEvent(e: Json): UpgradeEvent {
  const t = e.topicJson ?? [];
  return {
    contract: e.contractId,
    txHash: e.txHash,
    ledger: e.ledger,
    closedAt: e.ledgerClosedAt,
    from: executable(t[1]),
    to: executable(t[2]),
  };
}

/** The ledger a `getEvents` cursor points into (the cursor's TOID, high 32 bits). */
export function cursorLedger(cursor: string): number {
  return Number(BigInt(cursor.split('-')[0]) >> 32n);
}

export async function upgradeEvents(rpc: MainnetRpc, start: number, end: number, pause: (ms: number) => Promise<void>): Promise<UpgradeEvent[]> {
  const out: UpgradeEvent[] = [];
  const filters = [{ type: 'system', topics: [[EXECUTABLE_UPDATE_TOPIC, '**']] }];
  let cursor: string | undefined;
  for (let page = 0; page < 10_000; page++) {
    const r = await rpc.call('getEvents', {
      ...(cursor ? {} : { startLedger: start }),
      filters,
      xdrFormat: 'json',
      pagination: { limit: 1000, ...(cursor ? { cursor } : {}) },
    });
    for (const e of r.events) if (e.ledger >= start && e.ledger <= end) out.push(parseUpgradeEvent(e));
    if (!r.cursor || r.cursor === cursor) break;
    if (cursorLedger(r.cursor) >= end || r.events.some((e: Json) => e.ledger > end)) break;
    cursor = r.cursor;
    await pause(150);
  }
  return out;
}

// ---------------------------------------------------------------- classification

export interface AccountControl {
  /** True when one signer's weight alone meets the medium threshold. */
  singleKey: boolean;
  signers: number;
  threshold: number;
}

export function accountControl(horizonAccount: Json): AccountControl {
  const signers = (horizonAccount.signers ?? []).filter((s: Json) => s.weight > 0);
  const threshold = Math.max(1, horizonAccount.thresholds?.med_threshold ?? 0);
  return { singleKey: signers.some((s: Json) => s.weight >= threshold), signers: signers.length, threshold };
}

export interface TxShape {
  /** The contract the transaction calls first, or null when it is not a contract call. */
  entry: string | null;
  entryFunction: string | null;
  /** Addresses that signed an auth entry (the source account for source-account credentials). */
  authorizers: string[];
}

function innerTx(envelope: Json): Json {
  if (envelope.tx_fee_bump) return envelope.tx_fee_bump.tx.inner_tx.tx.tx;
  return envelope.tx?.tx;
}

export function txShape(envelope: Json): TxShape {
  const tx = innerTx(envelope);
  const op = tx?.operations?.[0];
  const source: string = op?.source_account ?? tx?.source_account;
  const ihf = op?.body?.invoke_host_function;
  const call = ihf?.host_function?.invoke_contract;
  const authorizers = new Set<string>();
  for (const entry of ihf?.auth ?? []) {
    const c = entry.credentials;
    if (c === 'source_account') {
      authorizers.add(source);
    } else if (c && typeof c === 'object') {
      const inner = Object.values(c)[0] as Json;
      if (inner?.address) authorizers.add(inner.address);
    }
  }
  return { entry: call?.contract_address ?? null, entryFunction: call?.function_name ?? null, authorizers: [...authorizers] };
}

export type Route =
  | 'single-key account, direct call'
  | 'multi-signature account, direct call'
  | 'contract account, direct call'
  | 'through another contract'
  | 'no authorizer listed'
  | 'unknown';

export const ROUTES: Route[] = [
  'single-key account, direct call',
  'multi-signature account, direct call',
  'contract account, direct call',
  'through another contract',
  'no authorizer listed',
  'unknown',
];

/**
 * One label per transaction, first match wins:
 * - "through another contract": the transaction's first call is to a contract that
 *   was not upgraded (a timelock, multisig, governor, factory ...).
 * - "no authorizer listed": the call went straight to the upgraded contract with no
 *   auth entry.
 * - "contract account": an authorizer is a contract (a smart wallet, a multisig
 *   contract; its own rules are not read).
 * - "single-key account": every authorizer is an account in which one key meets
 *   the medium threshold.
 * - "multi-signature account": otherwise.
 */
export function route(shape: TxShape | null, upgraded: Set<string>, accounts: Map<string, AccountControl | null>): Route {
  if (!shape) return 'unknown';
  if (!shape.entry || !upgraded.has(shape.entry)) return 'through another contract';
  if (shape.authorizers.length === 0) return 'no authorizer listed';
  if (shape.authorizers.some((a) => a.startsWith('C'))) return 'contract account, direct call';
  const controls = shape.authorizers.map((a) => accounts.get(a));
  if (controls.some((c) => !c)) return 'unknown';
  return controls.every((c) => c!.singleKey) ? 'single-key account, direct call' : 'multi-signature account, direct call';
}

// ---------------------------------------------------------------- report

export interface TxRecord {
  txHash: string;
  ledger: number;
  closedAt: string;
  contracts: string[];
  entry: string | null;
  entryFunction: string | null;
  authorizers: string[];
  route: Route;
}

export interface ScanReport {
  window: { startLedger: number; endLedger: number; startTime: string; endTime: string };
  scannedAt: string;
  events: number;
  transactions: number;
  contracts: number;
  byRoute: Record<Route, { transactions: number; contracts: number }>;
  /** Contracts whose every upgrade in the window was a direct call by one and the same account. */
  contractsUpgradedBySingleAccountOnly: number;
  distinctAuthorizers: number;
  transitions: { distinct: number; toMoreThanOneContract: number; largest: number };
  selfAuthorizedUpgrades: number;
  records: TxRecord[];
}

export function summarize(events: UpgradeEvent[], records: TxRecord[], window: ScanReport['window'], scannedAt: string): ScanReport {
  const byRoute = Object.fromEntries(ROUTES.map((r) => [r, { transactions: 0, contracts: 0 }])) as ScanReport['byRoute'];
  const contractsByRoute = new Map<Route, Set<string>>(ROUTES.map((r) => [r, new Set()]));
  for (const rec of records) {
    byRoute[rec.route].transactions++;
    for (const c of rec.contracts) contractsByRoute.get(rec.route)!.add(c);
  }
  for (const r of ROUTES) byRoute[r].contracts = contractsByRoute.get(r)!.size;

  const upgradersOf = new Map<string, Set<string>>();
  const indirect = new Set<string>();
  for (const rec of records) {
    for (const c of rec.contracts) {
      if (rec.route === 'through another contract' || rec.route === 'unknown' || rec.authorizers.length !== 1) indirect.add(c);
      if (!upgradersOf.has(c)) upgradersOf.set(c, new Set());
      for (const a of rec.authorizers) upgradersOf.get(c)!.add(a);
    }
  }
  let singleAccountOnly = 0;
  for (const [c, who] of upgradersOf) if (!indirect.has(c) && who.size === 1 && [...who][0].startsWith('G')) singleAccountOnly++;

  const transition = new Map<string, Set<string>>();
  for (const e of events) {
    const k = `${e.from}>${e.to}`;
    if (!transition.has(k)) transition.set(k, new Set());
    transition.get(k)!.add(e.contract);
  }
  const sizes = [...transition.values()].map((s) => s.size);

  return {
    window,
    scannedAt,
    events: events.length,
    transactions: records.length,
    contracts: new Set(events.map((e) => e.contract)).size,
    byRoute,
    contractsUpgradedBySingleAccountOnly: singleAccountOnly,
    distinctAuthorizers: new Set(records.flatMap((r) => r.authorizers)).size,
    transitions: {
      distinct: transition.size,
      toMoreThanOneContract: sizes.filter((n) => n > 1).length,
      largest: sizes.length ? Math.max(...sizes) : 0,
    },
    selfAuthorizedUpgrades: records.filter((r) => r.authorizers.length === 1 && r.contracts.includes(r.authorizers[0])).length,
    records,
  };
}

const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : '-');

export const SCAN_LIMITS = [
  'Only the RPC retention window (about 7 days) is visible; older upgrades are not counted.',
  'A contract account (smart wallet, multisig contract) is counted as one authorizer; its internal rules (how many keys, any delay) are not read.',
  'A delay built into the upgraded contract itself, or a key held off-chain by several people, is not visible.',
  'Test and toy contracts are counted like any other; balances and value held are not measured.',
  'Single-key means one signer of the account meets its medium threshold, read from Horizon at scan time, not at upgrade time.',
];

export function formatReport(r: ScanReport): string {
  const lines: string[] = [];
  lines.push(`Stellar mainnet contract upgrades, ledgers ${r.window.startLedger}-${r.window.endLedger} (${r.window.startTime} to ${r.window.endTime})`);
  lines.push(`scanned ${r.scannedAt}; read-only`);
  lines.push('');
  lines.push(`upgrade events        ${r.events}`);
  lines.push(`transactions          ${r.transactions}`);
  lines.push(`contracts upgraded    ${r.contracts}`);
  lines.push('');
  lines.push('who authorized the upgrade, and how the call reached the contract:');
  lines.push('');
  lines.push('| route | transactions | contracts |');
  lines.push('|---|---|---|');
  for (const route of ROUTES) {
    const b = r.byRoute[route];
    if (route === 'unknown' && b.transactions === 0) continue;
    lines.push(`| ${route} | ${b.transactions} (${pct(b.transactions, r.transactions)}) | ${b.contracts} |`);
  }
  lines.push('');
  lines.push(`contracts whose every upgrade was a direct call by one account: ${r.contractsUpgradedBySingleAccountOnly} of ${r.contracts}`);
  lines.push(`contract accounts that upgraded their own code: ${r.selfAuthorizedUpgrades} transactions`);
  lines.push(`distinct authorizers: ${r.distinctAuthorizers}`);
  lines.push(
    `distinct old->new code transitions: ${r.transitions.distinct}; applied to more than one contract: ${r.transitions.toMoreThanOneContract}; largest: ${r.transitions.largest} contracts`,
  );
  lines.push('');
  lines.push('This report counts how upgrades were authorized. It does not say any contract is safe or unsafe.');
  lines.push('What it cannot see:');
  for (const l of SCAN_LIMITS) lines.push(`- ${l}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- run

export interface ScanOptions {
  rpcUrl?: string;
  horizonUrl?: string;
  startLedger?: number;
  endLedger?: number;
  http?: HttpOptions;
  log?: (line: string) => void;
}

export async function scan(opts: ScanOptions = {}): Promise<ScanReport> {
  const http = opts.http ?? {};
  const pause = http.sleep ?? realSleep;
  const log = opts.log ?? (() => {});
  const rpc = new MainnetRpc(opts.rpcUrl ?? MAINNET_RPC, http);
  const horizon = (opts.horizonUrl ?? MAINNET_HORIZON).replace(/\/$/, '');

  const health = await rpc.call('getHealth');
  const start = opts.startLedger ?? health.oldestLedger + 20; // margin: the window moves while we read
  const end = opts.endLedger ?? health.latestLedger;
  if (start < health.oldestLedger || end > health.latestLedger || start > end) {
    throw new Error(`ledger window ${start}-${end} is outside what this RPC keeps (${health.oldestLedger}-${health.latestLedger})`);
  }
  const closeTime = async (seq: number) => {
    const r = await rpc.call('getLedgers', { startLedger: seq, pagination: { limit: 1 } });
    return new Date(Number(r.ledgers[0].ledgerCloseTime) * 1000).toISOString();
  };
  const window = { startLedger: start, endLedger: end, startTime: await closeTime(start), endTime: await closeTime(end) };

  log(`reading upgrade events in ledgers ${start}-${end} ...`);
  const events = await upgradeEvents(rpc, start, end, pause);
  const byTx = new Map<string, UpgradeEvent[]>();
  for (const e of events) byTx.set(e.txHash, [...(byTx.get(e.txHash) ?? []), e]);
  log(`${events.length} events in ${byTx.size} transactions; reading transactions ...`);

  const shapes = new Map<string, TxShape | null>();
  let n = 0;
  for (const hash of byTx.keys()) {
    const tx = await rpc.call('getTransaction', { hash, xdrFormat: 'json' });
    shapes.set(hash, tx?.envelopeJson ? txShape(tx.envelopeJson) : null);
    if (++n % 50 === 0) log(`  ${n}/${byTx.size}`);
    await pause(80);
  }

  const accounts = new Map<string, AccountControl | null>();
  const accountIds = new Set([...shapes.values()].flatMap((s) => s?.authorizers ?? []).filter((a) => a.startsWith('G')));
  log(`reading ${accountIds.size} accounts from Horizon ...`);
  for (const id of accountIds) {
    const acc = await fetchJson(`${horizon}/accounts/${id}`, undefined, http);
    accounts.set(id, acc ? accountControl(acc) : null);
    await pause(120);
  }

  const records: TxRecord[] = [];
  for (const [hash, evs] of byTx) {
    const shape = shapes.get(hash) ?? null;
    const upgraded = new Set(evs.map((e) => e.contract));
    records.push({
      txHash: hash,
      ledger: evs[0].ledger,
      closedAt: evs[0].closedAt,
      contracts: [...upgraded],
      entry: shape?.entry ?? null,
      entryFunction: shape?.entryFunction ?? null,
      authorizers: shape?.authorizers ?? [],
      route: route(shape, upgraded, accounts),
    });
  }
  return summarize(events, records, window, new Date().toISOString());
}
