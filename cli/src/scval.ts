// Encoding and decoding of the Gate's argument and result types. Pure: no network.
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';

export const PASS = 1;
export const DRILL_ABORTED = 2;
export const FAIL_BASE = 100_000;
export const CHECK_UPGRADE_REFUSED = 98;
export const CHECK_NOT_UPGRADEABLE = 99;

export type Rule = { kind: 'same' } | { kind: 'succeeds' } | { kind: 'becomes'; type: ValueType; value: string };
export interface CheckSpec {
  func: string;
  rule: Rule;
}
export type CallStyle = { kind: 'plain' } | { kind: 'operator'; address: string };

export const VALUE_TYPES = ['u32', 'i32', 'u64', 'i64', 'u128', 'i128', 'bool', 'symbol', 'string', 'address'] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

const FUNC_NAME = /^[A-Za-z0-9_]{1,32}$/;

/**
 * Parses a check list such as `get=same,version=becomes:u32:2,owner=succeeds`.
 * Checks call functions without arguments.
 */
export function parseChecks(text: string): CheckSpec[] {
  if (text.trim() === '') return [];
  return text.split(',').map((part) => parseCheck(part.trim()));
}

function parseCheck(part: string): CheckSpec {
  const eq = part.indexOf('=');
  if (eq < 1) throw new Error(`check "${part}": expected <function>=<rule>`);
  const func = part.slice(0, eq);
  if (!FUNC_NAME.test(func)) throw new Error(`check "${part}": "${func}" is not a contract function name`);
  const [rule, type, ...rest] = part.slice(eq + 1).split(':');
  if (rule === 'same' && type === undefined) return { func, rule: { kind: 'same' } };
  if (rule === 'succeeds' && type === undefined) return { func, rule: { kind: 'succeeds' } };
  if (rule === 'becomes') {
    const value = rest.join(':');
    if (!(VALUE_TYPES as readonly string[]).includes(type) || value === '') {
      throw new Error(`check "${part}": expected becomes:<${VALUE_TYPES.join('|')}>:<value>`);
    }
    encodeValue(type as ValueType, value); // validate now, not at launch
    return { func, rule: { kind: 'becomes', type: type as ValueType, value } };
  }
  throw new Error(`check "${part}": rule must be same, succeeds or becomes:<type>:<value>`);
}

/** A typed value as an `ScVal`. */
export function encodeValue(type: ValueType, value: string): xdr.ScVal {
  switch (type) {
    case 'bool':
      if (value !== 'true' && value !== 'false') throw new Error(`"${value}" is not a bool`);
      return xdr.ScVal.scvBool(value === 'true');
    case 'symbol':
    case 'string':
      return nativeToScVal(value, { type });
    case 'address':
      return Address.fromString(value).toScVal();
    default: {
      if (!/^-?\d+$/.test(value)) throw new Error(`"${value}" is not an integer`);
      return nativeToScVal(BigInt(value), { type });
    }
  }
}

function symbol(s: string): xdr.ScVal {
  return xdr.ScVal.scvSymbol(s);
}

/** A unit or tuple enum variant, as `#[contracttype]` encodes it. */
function variant(name: string, ...fields: xdr.ScVal[]): xdr.ScVal {
  return xdr.ScVal.scvVec([symbol(name), ...fields]);
}

/** A struct, as `#[contracttype]` encodes it: a map with keys in sorted order. */
function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const keys = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(keys.map((k) => new xdr.ScMapEntry({ key: symbol(k), val: fields[k] })));
}

export function encodeRule(rule: Rule): xdr.ScVal {
  switch (rule.kind) {
    case 'same':
      return variant('Same');
    case 'succeeds':
      return variant('Succeeds');
    case 'becomes':
      // The Gate compares values by their XDR encoding, so it takes the expected value already encoded.
      return variant('Becomes', xdr.ScVal.scvBytes(Buffer.from(encodeValue(rule.type, rule.value).toXDR())));
  }
}

export function encodeCheck(check: CheckSpec): xdr.ScVal {
  return struct({ args: xdr.ScVal.scvVec([]), func: symbol(check.func), rule: encodeRule(check.rule) });
}

/** The same check list for every target (the contract allows one list per target). */
export function encodeChecks(checks: CheckSpec[], targetCount: number): xdr.ScVal {
  const list = xdr.ScVal.scvVec(checks.map(encodeCheck));
  return xdr.ScVal.scvVec(Array.from({ length: targetCount }, () => list));
}

export function encodeCallStyle(style: CallStyle): xdr.ScVal {
  return style.kind === 'plain' ? variant('Plain') : variant('WithOperator', Address.fromString(style.address).toScVal());
}

export function encodeTargets(targets: string[]): xdr.ScVal {
  return xdr.ScVal.scvVec(targets.map((t) => Address.fromString(t).toScVal()));
}

export function encodeHash(hex: string): xdr.ScVal {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error(`"${hex}" is not a 32-byte hex wasm hash`);
  return xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));
}

/** Arguments of the target's `upgrade` call for a call style. */
export function upgradeArgs(hashHex: string, style: CallStyle): xdr.ScVal[] {
  const args = [encodeHash(hashHex)];
  if (style.kind === 'operator') args.push(Address.fromString(style.address).toScVal());
  return args;
}

export type Status = { kind: 'pending' } | { kind: 'cancelled' } | { kind: 'launched' } | { kind: 'failed'; code: number };

export interface Proposal {
  targets: string[];
  newWasmHash: string;
  checks: { func: string; rule: string }[][];
  callStyle: CallStyle;
  eta: bigint;
  status: Status;
}

/** Decodes the Gate's `Proposal` (as returned by `get`). */
export function decodeProposal(val: xdr.ScVal): Proposal {
  const p = scValToNative(val) as Record<string, unknown>;
  const style = p.call_style as [string, string?];
  const status = p.status as [string, number?];
  return {
    targets: (p.targets as string[]).map(String),
    newWasmHash: Buffer.from(p.new_wasm_hash as Uint8Array).toString('hex'),
    checks: (p.checks as { func: string; rule: [string, Uint8Array?] }[][]).map((list) =>
      list.map((c) => ({ func: String(c.func), rule: describeRule(c.rule) })),
    ),
    callStyle: style[0] === 'Plain' ? { kind: 'plain' } : { kind: 'operator', address: String(style[1]) },
    eta: BigInt(p.eta as bigint),
    status: decodeStatus(status),
  };
}

function describeRule(rule: [string, Uint8Array?]): string {
  if (rule[0] !== 'Becomes') return rule[0];
  const expected = xdr.ScVal.fromXDR(Buffer.from(rule[1] as Uint8Array));
  return `Becomes(${String(scValToNative(expected))})`;
}

function decodeStatus(s: [string, number?]): Status {
  switch (s[0]) {
    case 'Pending':
      return { kind: 'pending' };
    case 'Cancelled':
      return { kind: 'cancelled' };
    case 'Launched':
      return { kind: 'launched' };
    case 'Failed':
      return { kind: 'failed', code: Number(s[1]) };
    default:
      throw new Error(`unknown proposal status ${s[0]}`);
  }
}

/** `(target, check)` positions of a FAIL code, or null. */
export function decodeFail(code: number): { target: number; check: number } | null {
  if (code < FAIL_BASE) return null;
  const rest = code - FAIL_BASE;
  return { target: Math.floor(rest / 100), check: rest % 100 };
}

/** One line a person can read. Positions are shown starting at 1. */
export function explainVerdict(code: number, proposal?: Pick<Proposal, 'targets' | 'checks'>): string {
  if (code === PASS) return 'PASS: every target passed every check and can still be upgraded';
  if (code === DRILL_ABORTED) return 'FAIL: the drill did not return a verdict';
  const at = decodeFail(code);
  if (!at) return `FAIL: unknown code ${code}`;
  const target = proposal?.targets[at.target];
  const where = `target ${at.target + 1}${target ? ` (${short(target)})` : ''}`;
  if (at.check === CHECK_UPGRADE_REFUSED) return `FAIL at ${where}: it refused the upgrade (no permission, or unknown wasm hash)`;
  if (at.check === CHECK_NOT_UPGRADEABLE) return `FAIL at ${where}: the new code could not be upgraded again`;
  const check = proposal?.checks[at.target]?.[at.check];
  return `FAIL at ${where}, check ${at.check + 1}${check ? ` (${check.func} ${check.rule})` : ''}`;
}

export function short(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}
