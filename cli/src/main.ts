#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { HELP, parseArgs } from './args.ts';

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
    // Commands are wired up once the Gate contract exists (milestone 9).
    process.stderr.write(`airlock: "${parsed.command}" is not available in this build yet.\n`);
    process.exitCode = 3;
    break;
}
