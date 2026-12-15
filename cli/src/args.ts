// Command-line parsing for `airlock`. No dependencies; pure and testable.

export const COMMANDS = ['propose', 'status', 'cancel', 'launch', 'scan'] as const;
export type Command = (typeof COMMANDS)[number];

/** Flags that never take a value, so `--yes extra` keeps `extra` as a positional. */
export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['yes', 'json', 'help']);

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

Options:
  -h, --help      show this help
  -V, --version   show the version
`;
