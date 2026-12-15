#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { HELP, parseArgs } from './args.ts';
import { UsageError, runCommand } from './commands.ts';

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
    if (parsed.command === 'scan') {
      process.stderr.write('airlock: "scan" is not available in this build yet.\n');
      process.exitCode = 3;
      break;
    }
    try {
      process.stdout.write(`${await runCommand(parsed.command, parsed.flags)}\n`);
    } catch (err) {
      process.stderr.write(`airlock ${parsed.command}: ${(err as Error).message}\n`);
      process.exitCode = err instanceof UsageError ? 2 : 1;
    }
    break;
}
