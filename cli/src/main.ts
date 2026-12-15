#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { HELP, parseArgs } from './args.ts';
import { UsageError, runCommand } from './commands.ts';
import { runScan } from './scan-command.ts';

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}

const parsed = parseArgs(process.argv.slice(2));
switch (parsed.kind) {
  case 'help':
    process.stdout.write(HELP);
    break;
  case 'version':
    process.stdout.write(`${version()}\n`);
    break;
  case 'error':
    process.stderr.write(`airlock: ${parsed.message}\n`);
    process.exitCode = 2;
    break;
  case 'command':
    try {
      const out =
        parsed.command === 'scan'
          ? await runScan(parsed.flags, (line) => process.stderr.write(`${line}\n`))
          : await runCommand(parsed.command, parsed.flags);
      process.stdout.write(`${out}\n`);
    } catch (err) {
      process.stderr.write(`airlock ${parsed.command}: ${(err as Error).message}\n`);
      process.exitCode = err instanceof UsageError ? 2 : 1;
    }
    break;
}
