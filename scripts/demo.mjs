#!/usr/bin/env node
// One-command Airlock demo on testnet.
//
//   npm run build:contracts && npm run demo
//
// 1. Creates a throwaway testnet account in the Stellar CLI key store and funds it
//    from friendbot (or uses AIRLOCK_SOURCE). Airlock never sees its secret key.
// 2. Deploys the Simulator, the Gate and a fleet of example vaults whose upgrader is
//    the Gate, and stores a balance in each vault.
// 3. Proposes three upgrades to the whole fleet, plus one it then cancels, and waits
//    out the timelock:
//    a. a version that loses the balance            -> FAIL, nothing changes
//    b. a version that cannot be upgraded again     -> FAIL, nothing changes
//    c. a good version                              -> PASS, every vault upgraded
// 4. Prints every transaction with an explorer link and writes demo-result.json.
//
// Only testnet. Costs nothing but friendbot lumens.
//
// `npm run demo -- --present` is the same run for a screen recording: scene titles,
// a short explanation per scene, a pause after each scene (Enter to go on; 4 s when
// stdin is not a terminal), fleet tables, a countdown and large verdicts.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import { Address, nativeToScVal, scValToNative } from '@stellar/stellar-sdk';
import { Chain } from '../cli/src/chain.ts';
import { EXPLORER_CONTRACT, EXPLORER_TX, networkFromEnv } from '../cli/src/config.ts';
import { Gate } from '../cli/src/gate.ts';
import { explainVerdict, parseChecks } from '../cli/src/scval.ts';
import { generateFundedIdentity, identitySigner } from '../cli/src/signer.ts';

const FLEET = Number(process.env.AIRLOCK_DEMO_FLEET ?? 5);
const DELAY = Number(process.env.AIRLOCK_DEMO_DELAY ?? 20); // seconds of timelock
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WASM_DIR = join(ROOT, 'target', 'wasm32v1-none', 'release');
const CHECKS = parseChecks('get=same,version=becomes:u32:2');

const PRESENT = process.argv.includes('--present') || process.env.AIRLOCK_DEMO_PRESENT === '1';

const rows = [];
const log = (text) => process.stdout.write(`${text}\n`);
/** Detail lines: printed in the normal run, hidden in presentation mode. */
const detail = (text) => {
  if (!PRESENT) log(text);
};
/** Lines only for presentation mode. */
const present = (text) => {
  if (PRESENT) log(text);
};
const record = (what, kind, value, note = '') => {
  rows.push({ what, kind, value, note });
  detail(`  ${what}: ${value}${note ? `  (${note})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (id) => `${id.slice(0, 4)}…${id.slice(-4)}`;

// ---- presentation mode helpers (no-ops in the normal run)
const style = (fmt, text) => styleText(fmt, text, { stream: process.stdout });
let sceneNo = 0;
function scene(title, ...explain) {
  if (!PRESENT) return;
  sceneNo++;
  log('');
  log(style(['bold', 'cyan'], `━━ ${sceneNo}. ${title} ${'━'.repeat(Math.max(3, 60 - title.length))}`));
  for (const line of explain) log(style('dim', `   ${line}`));
  log('');
}
async function pause() {
  if (!PRESENT) return;
  if (!process.stdin.isTTY) return sleep(4000);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((r) => rl.question(style('dim', '   ▸ Enter'), () => r()));
  rl.close();
}
function fleetTable(state, vaults, highlight) {
  if (!PRESENT) return;
  log(`   ${style('bold', 'vault        version   balance')}`);
  state.forEach((s, i) => {
    const row = `   ${short(vaults[i]).padEnd(13)}v${String(s.version).padEnd(9)}${String(s.balance)}`;
    log(highlight ? style(highlight, row) : row);
  });
}
async function countdown(seconds) {
  if (!PRESENT) return sleep(seconds * 1000);
  for (let s = seconds; s > 0; s--) {
    process.stdout.write(`\r   ${style('yellow', `timelock: launch possible in ${String(s).padStart(2)} s`)}   `);
    await sleep(1000);
  }
  process.stdout.write(`\r   ${style('green', 'timelock over: the proposals can be launched now')}        \n`);
}

function wasm(name) {
  const file = join(WASM_DIR, `${name}.wasm`);
  if (!existsSync(file)) {
    throw new Error(`${file} is missing. Run "npm run build:contracts" first.`);
  }
  return readFileSync(file);
}

async function fleetState(chain, vaults) {
  const out = [];
  for (const v of vaults) {
    const version = Number(scValToNative(await chain.read(v, 'version')));
    const balance = BigInt(scValToNative(await chain.read(v, 'get')));
    out.push({ version, balance });
  }
  return out;
}

const describeState = (s) => s.map((x) => `v${x.version}/${x.balance}`).join(' ');

async function main() {
  const network = networkFromEnv();
  log(PRESENT ? style('bold', 'Airlock: timelocked, drilled contract upgrades on Stellar — live on testnet') : `Airlock demo on testnet (${network.rpcUrl})`);

  // 1. Account
  scene('Setup', 'A throwaway testnet account, the Airlock Gate and Simulator,', 'and a fleet of 5 example vaults that each hold a balance.');
  let signer;
  if (process.env.AIRLOCK_SOURCE) {
    signer = identitySigner(process.env.AIRLOCK_SOURCE, network);
    log(`account: ${signer.publicKey} (identity ${process.env.AIRLOCK_SOURCE})`);
  } else {
    const name = `airlock-demo-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
    log(`creating and funding a throwaway testnet identity "${name}" ...`);
    signer = generateFundedIdentity(name, network);
    log(`account: ${signer.publicKey}  (remove later with: stellar keys rm ${name})`);
  }
  const chain = new Chain(network, signer);
  const me = Address.fromString(signer.publicKey).toScVal();

  // 2. Code and contracts
  log(PRESENT ? 'uploading contract code ...' : '\nuploading contract code ...');
  const hash = {};
  for (const name of ['airlock_simulator', 'airlock_gate', 'vault_v1', 'vault_v2_good', 'vault_v2_lost_field', 'vault_v2_no_upgrade']) {
    hash[name] = (await chain.uploadWasm(wasm(name))).hash;
    detail(`  ${name}: ${hash[name]}`);
  }

  log(PRESENT ? 'deploying Simulator and Gate ...' : '\ndeploying Simulator and Gate ...');
  const sim = await chain.deploy(hash.airlock_simulator, []);
  record('Simulator', 'contract', sim.id);
  const gateDeploy = await chain.deploy(hash.airlock_gate, [
    me,
    Address.fromString(sim.id).toScVal(),
    nativeToScVal(BigInt(DELAY), { type: 'u64' }),
  ]);
  record('Gate', 'contract', gateDeploy.id, `admin = demo account, minimum delay ${DELAY} s`);
  const gate = new Gate(chain, gateDeploy.id);
  present(`  Gate ${gateDeploy.id}`);

  log(PRESENT ? `deploying ${FLEET} vaults (v1); their upgrader is the Gate ...` : `\ndeploying ${FLEET} vaults (v1) whose upgrader is the Gate, with balances ...`);
  const vaults = [];
  for (let i = 0; i < FLEET; i++) {
    const v = await chain.deploy(hash.vault_v1, [me, Address.fromString(gate.id).toScVal()]);
    await chain.invoke(v.id, 'set', [nativeToScVal(BigInt(100 * (i + 1)), { type: 'i128' })]);
    vaults.push(v.id);
    detail(`  vault ${i + 1}: ${v.id}`);
  }
  const before = await fleetState(chain, vaults);
  detail(`fleet before: ${describeState(before)}   (version/balance per vault)`);
  if (PRESENT) log('');
  fleetTable(before, vaults);
  await pause();

  // 3. Proposals
  scene(
    'Propose: announce, then wait in public',
    'Three new versions are proposed for the whole fleet. Each proposal fixes its checks now:',
    '  get      = Same        (the balance must read the same after the upgrade)',
    '  version  = Becomes 2   (the intended change)',
    'plus, always: the contract must still be upgradeable.',
  );
  detail(`\nproposing upgrades to the whole fleet, checks: get=same, version=becomes 2 ...`);
  const proposal = async (label, wasmHash) => {
    const { id, tx } = await gate.propose({ targets: vaults, wasmHash, checks: CHECKS, callStyle: { kind: 'plain' }, delaySeconds: DELAY });
    record(`propose: ${label}`, 'tx', tx.hash, `proposal ${id}`);
    present(`   proposal ${id}: ${label}`);
    return id;
  };
  const lost = await proposal('version that loses the balance', hash.vault_v2_lost_field);
  const stuck = await proposal('version that cannot be upgraded again', hash.vault_v2_no_upgrade);
  const good = await proposal('good version', hash.vault_v2_good);
  const dropped = await proposal('to be cancelled', hash.vault_v2_good);
  const cancel = await gate.cancel(dropped);
  record('cancel', 'tx', cancel.hash, `proposal ${dropped} cancelled during the waiting period`);
  present(`   proposal ${dropped}: cancelled during the waiting period`);
  await pause();

  // 4. Launches
  scene(
    'Timelock',
    `Nobody can launch before the wait ends (${DELAY} s here so the demo is short;`,
    'a real deployment would wait days). Users can see the change coming and exit.',
  );
  detail(`\nwaiting out the ${DELAY} s timelock ...`);
  await countdown(DELAY + 6);
  const launch = async (label, id, explain) => {
    scene(`Launch: ${label}`, ...explain);
    for (let attempt = 0; ; attempt++) {
      try {
        const { code, tx } = await gate.launch(id);
        const p = await gate.get(id);
        const after = await fleetState(chain, vaults);
        record(`launch: ${label}`, 'tx', tx.hash, `${explainVerdict(code, p)}; fleet after: ${describeState(after)}`);
        if (PRESENT) {
          log(code === 1 ? style(['bold', 'green'], '   ✓ PASS') : style(['bold', 'red'], '   ✗ FAIL'));
          log(`   ${explainVerdict(code, p)}`);
          log('');
          fleetTable(after, vaults, code === 1 ? 'green' : undefined);
          log(style('dim', `   ${EXPLORER_TX}${tx.hash}`));
          await pause();
        }
        return { code, after };
      } catch (err) {
        if (attempt < 6 && /TooEarly/.test(err.message)) {
          await sleep(5000);
          continue;
        }
        throw err;
      }
    }
  };
  detail('launching ...');
  const a = await launch('version that loses the balance', lost, [
    'One transaction: read with the old code, upgrade, read with the new code,',
    'check the rules, then always roll back. This version reads the balance from a new key.',
  ]);
  const b = await launch('version that cannot be upgraded again', stuck, [
    'This version has no upgrade function: once installed, nobody could fix it.',
  ]);
  const c = await launch('good version', good, ['Same drill. If it passes, the real upgrade follows in the same transaction.']);

  // 5. Result
  const ok =
    a.code !== 1 && a.after.every((s, i) => s.version === 1 && s.balance === before[i].balance) &&
    b.code !== 1 && b.after.every((s, i) => s.version === 1 && s.balance === before[i].balance) &&
    c.code === 1 && c.after.every((s, i) => s.version === 2 && s.balance === before[i].balance);

  scene('Result', 'Both bad versions were stopped on-chain and nothing changed; the good one upgraded all 5 vaults.', 'Every step is a testnet transaction:');
  if (PRESENT) {
    for (const r of rows) {
      const link = r.kind === 'tx' ? `${EXPLORER_TX}${r.value}` : `${EXPLORER_CONTRACT}${r.value}`;
      log(`   ${r.what.padEnd(48)} ${link}`);
    }
  } else {
    log('\n| what | contract / transaction | link |');
    log('|---|---|---|');
    for (const r of rows) {
      const link = r.kind === 'tx' ? `${EXPLORER_TX}${r.value}` : `${EXPLORER_CONTRACT}${r.value}`;
      log(`| ${r.what}${r.note ? ` — ${r.note}` : ''} | \`${r.value}\` | ${link} |`);
    }
    log(`\nvaults: ${vaults.join(', ')}`);
  }
  log(ok ? '\nDEMO PASSED: both bad versions were stopped with every vault untouched; the good one upgraded the whole fleet with balances kept.' : '\nDEMO FAILED: the results above do not match the expected outcome.');

  writeFileSync(
    join(process.cwd(), 'demo-result.json'),
    JSON.stringify({ date: new Date().toISOString(), network: 'testnet', gate: gate.id, simulator: sim.id, vaults, before, rows, passed: ok }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2),
  );
  log('wrote demo-result.json');
  if (!ok) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`demo failed: ${err.message}\n`);
  process.exitCode = 1;
});
