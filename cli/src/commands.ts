// The `airlock` commands. Flag checking is pure and tested; the rest talks to the network.
import { StrKey } from '@stellar/stellar-sdk';
import { Chain } from './chain.ts';
import { EXPLORER_TX, networkFromEnv } from './config.ts';
import { Gate } from './gate.ts';
import { explainVerdict, parseChecks, type CallStyle, type CheckSpec, type Proposal } from './scval.ts';
import { identitySigner } from './signer.ts';

export type Flags = Record<string, string | true>;

export class UsageError extends Error {}

export function flag(flags: Flags, name: string, envName?: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = flags[name] ?? (envName ? env[envName] : undefined);
  if (v === undefined || v === '' || v === true) {
    throw new UsageError(`missing --${name}${envName ? ` (or ${envName})` : ''}`);
  }
  return v;
}

export function parseContractId(text: string, what: string): string {
  if (!StrKey.isValidContract(text)) throw new UsageError(`${what} "${text}" is not a contract address (C...)`);
  return text;
}

export function parseTargets(text: string): string[] {
  const targets = text.split(',').map((t) => t.trim()).filter((t) => t !== '');
  if (targets.length === 0) throw new UsageError('--targets is empty');
  return targets.map((t) => parseContractId(t, 'target'));
}

export function parseId(text: string): bigint {
  if (!/^\d+$/.test(text)) throw new UsageError(`--id "${text}" is not a proposal number`);
  return BigInt(text);
}

export function parseDelay(text: string): number {
  if (!/^\d+$/.test(text)) throw new UsageError(`--delay "${text}" is not a number of seconds`);
  return Number(text);
}

export function parseCallStyle(operator: string | true | undefined): CallStyle {
  if (operator === undefined) return { kind: 'plain' };
  if (operator === true) throw new UsageError('--operator needs an address');
  if (!StrKey.isValidContract(operator) && !StrKey.isValidEd25519PublicKey(operator)) {
    throw new UsageError(`--operator "${operator}" is not an address`);
  }
  return { kind: 'operator', address: operator };
}

export interface ProposeArgs {
  targets: string[];
  wasmHash: string;
  checks: CheckSpec[];
  callStyle: CallStyle;
  delaySeconds: number;
}

export function proposeArgs(flags: Flags): ProposeArgs {
  const wasmHash = flag(flags, 'wasm-hash');
  if (!/^[0-9a-f]{64}$/i.test(wasmHash)) throw new UsageError('--wasm-hash must be 64 hex characters');
  let checks: CheckSpec[];
  try {
    checks = parseChecks(flags.checks === undefined || flags.checks === true ? '' : flags.checks);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  return {
    targets: parseTargets(flag(flags, 'targets')),
    wasmHash: wasmHash.toLowerCase(),
    checks,
    callStyle: parseCallStyle(flags.operator),
    delaySeconds: parseDelay(flag(flags, 'delay')),
  };
}

export function describeProposal(id: bigint, p: Proposal, now: Date = new Date()): string {
  const eta = new Date(Number(p.eta) * 1000);
  const status =
    p.status.kind === 'failed'
      ? `failed (${p.status.code}): ${explainVerdict(p.status.code, p)}`
      : p.status.kind === 'pending'
        ? `pending, ${eta <= now ? 'can launch now' : `can launch from ${eta.toISOString()}`}`
        : p.status.kind;
  const lines = [
    `proposal ${id}: ${status}`,
    `  new wasm hash: ${p.newWasmHash}`,
    `  upgrade call:  ${p.callStyle.kind === 'plain' ? 'upgrade(hash)' : `upgrade(hash, ${p.callStyle.address})`}`,
    `  earliest launch: ${eta.toISOString()}`,
    `  targets (${p.targets.length}):`,
    ...p.targets.map((t, i) => `    ${i + 1}. ${t}  checks: ${p.checks[i].map((c) => `${c.func} ${c.rule}`).join(', ') || 'none (only "can still upgrade")'}`),
  ];
  return lines.join('\n');
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
}

/** Runs a network command and returns what to print. */
export async function runCommand(command: string, flags: Flags, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const network = networkFromEnv(env);
  const gateId = parseContractId(flag(flags, 'gate', 'AIRLOCK_GATE', env), 'gate');
  const signer = identitySigner(flag(flags, 'source', 'AIRLOCK_SOURCE', env), network);
  const gate = new Gate(new Chain(network, signer), gateId);
  const json = flags.json === true;

  switch (command) {
    case 'propose': {
      const input = proposeArgs(flags);
      const { id, tx } = await gate.propose(input);
      const p = await gate.get(id);
      return json
        ? jsonText({ id, eta: p.eta, tx: tx.hash })
        : `proposed: ${id}\n${describeProposal(id, p)}\ntransaction: ${EXPLORER_TX}${tx.hash}`;
    }
    case 'status': {
      const id = parseId(flag(flags, 'id'));
      const p = await gate.get(id);
      return json ? jsonText({ id, ...p }) : describeProposal(id, p);
    }
    case 'cancel': {
      const id = parseId(flag(flags, 'id'));
      const tx = await gate.cancel(id);
      return json ? jsonText({ id, tx: tx.hash }) : `cancelled: ${id}\ntransaction: ${EXPLORER_TX}${tx.hash}`;
    }
    case 'launch': {
      const id = parseId(flag(flags, 'id'));
      const { code, tx } = await gate.launch(id, { upgraderSigns: flags['upgrader-signs'] === true });
      const p = await gate.get(id);
      return json
        ? jsonText({ id, code, passed: code === 1, tx: tx.hash })
        : `${explainVerdict(code, p)}\ntransaction: ${EXPLORER_TX}${tx.hash}`;
    }
    default:
      throw new UsageError(`"${command}" is not available yet`);
  }
}
