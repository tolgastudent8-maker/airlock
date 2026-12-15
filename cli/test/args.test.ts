import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../src/args.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

test('no arguments shows help', () => {
  assert.deepEqual(parseArgs([]), { kind: 'help' });
  assert.deepEqual(parseArgs(['--help']), { kind: 'help' });
});

test('unknown command is an error', () => {
  const r = parseArgs(['deploy']);
  assert.equal(r.kind, 'error');
});

test('flags in both --k v and --k=v forms, plus boolean flags', () => {
  const r = parseArgs(['launch', '--id', '7', '--network=testnet', '--yes', 'extra']);
  assert.deepEqual(r, { kind: 'command', command: 'launch', flags: { id: '7', network: 'testnet', yes: true }, positionals: ['extra'] });
});

test('the binary prints help and exits 0', () => {
  const out = execFileSync(process.execPath, [MAIN, '--help'], { encoding: 'utf8' });
  assert.match(out, /Usage: airlock <command>/);
});

test('the binary exits 2 on an unknown command', () => {
  const r = spawnSync(process.execPath, [MAIN, 'nope'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown command/);
});
