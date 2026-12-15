// Command-line parsing for `airlock`. No dependencies; pure and testable.

export const COMMANDS = ['propose', 'status', 'cancel', 'launch', 'scan'] as const;
export type Command = (typeof COMMANDS)[number];

/** Flags that never take a value, so `--yes extra` keeps `extra` as a positional. */
export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['yes', 'json', 'help', 'upgrader-signs']);

export type Parsed =
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'command'; command: Command; flags: Record<string, string | true>; positionals: string[] }
  | { kind: 'error'; message: string };

export function parseArgs(argv: string[]): Parsed {
  if (argv.length === 0 || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
    return { kind: 'help' };
  }
  if (argv[0] === '--version' || argv[0] === '-V') {
    return { kind: 'version' };
  }
  const [name, ...rest] = argv;
  if (!(COMMANDS as readonly string[]).includes(name)) {
    return { kind: 'error', message: `unknown command "${name}". Run "airlock --help".` };
  }
  const flags: Record<string, string | true> = {};
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else if (!BOOLEAN_FLAGS.has(arg.slice(2)) && i + 1 < rest.length && !rest[i + 1].startsWith('--')) {
        flags[arg.slice(2)] = rest[++i];
      } else {
        flags[arg.slice(2)] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { kind: 'command', command: name as Command, flags, positionals };
}

export const HELP = `airlock: timelocked, drilled contract upgrades for Stellar (Soroban)

Usage: airlock <command> [options]

Commands:
  propose   announce an upgrade and start the waiting period
  status    show a proposal: targets, checks, ETA, state
  cancel    cancel a pending proposal
  launch    after the ETA: drill in one transaction, upgrade only if it passes
  scan      read-only mainnet report: who upgraded contracts, with what authority

Every command except scan:
  --gate <C...>       Gate contract (or AIRLOCK_GATE)
  --source <name>     a "stellar keys" identity that signs (or AIRLOCK_SOURCE).
                      Airlock never sees the secret key: "stellar tx sign" signs.
  --json              print JSON

propose:  --targets <C...,C...> --wasm-hash <hex> --delay <seconds>
          [--checks <list>] [--operator <address>]
          checks: comma-separated <function>=<rule>, rule is one of
            same | succeeds | becomes:<u32|i32|u64|i64|u128|i128|bool|symbol|string|address>:<value>
          example: --checks get=same,version=becomes:u32:2
          --operator: the target's upgrade takes (hash, operator), as in OpenZeppelin Upgradeable
status:   --id <n>
cancel:   --id <n>
launch:   --id <n> [--upgrader-signs]
          --upgrader-signs: the targets' upgrader is the signing account, not the Gate
scan:     [--start-ledger <n>] [--end-ledger <n>] [--out <file>] [--json]
          reads mainnet only (AIRLOCK_SCAN_RPC_URL, AIRLOCK_SCAN_HORIZON_URL); no key needed.
          default window: everything the RPC keeps (about 7 days). Writes scan-result.json.

Network: testnet only (STELLAR_RPC_URL, STELLAR_NETWORK_PASSPHRASE).

Options:
  -h, --help      show this help
  -V, --version   show the version
`;
