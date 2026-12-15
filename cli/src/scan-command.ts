import { writeFileSync } from 'node:fs';
import { UsageError } from './commands.ts';
import { MAINNET_HORIZON, MAINNET_RPC, formatReport, scan } from './scan.ts';

type Flags = Record<string, string | true>;

function ledgerFlag(flags: Flags, name: string): number | undefined {
  const v = flags[name];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !/^\d+$/.test(v)) throw new UsageError(`--${name} must be a ledger number`);
  return Number(v);
}

export function scanArgs(flags: Flags, env: NodeJS.ProcessEnv = process.env) {
  const out = flags.out ?? 'scan-result.json';
  if (typeof out !== 'string') throw new UsageError('--out needs a file name');
  return {
    rpcUrl: env.AIRLOCK_SCAN_RPC_URL || MAINNET_RPC,
    horizonUrl: env.AIRLOCK_SCAN_HORIZON_URL || MAINNET_HORIZON,
    startLedger: ledgerFlag(flags, 'start-ledger'),
    endLedger: ledgerFlag(flags, 'end-ledger'),
    out,
    json: flags.json === true,
  };
}

export async function runScan(flags: Flags, log: (line: string) => void, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const a = scanArgs(flags, env);
  const report = await scan({ rpcUrl: a.rpcUrl, horizonUrl: a.horizonUrl, startLedger: a.startLedger, endLedger: a.endLedger, log });
  writeFileSync(a.out, `${JSON.stringify(report, null, 1)}\n`);
  if (a.json) {
    const { records: _records, ...summary } = report;
    return JSON.stringify({ ...summary, file: a.out }, null, 2);
  }
  return `${formatReport(report)}\n\nper-transaction data: ${a.out}`;
}
