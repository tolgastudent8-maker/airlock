# Airlock

**Airlock announces an upgrade to a live Stellar contract and makes it wait in public, then rehearses it on the real stored data in one transaction. If the rehearsal passes, the upgrade goes through. If it fails, nothing changes and the rejection stays on-chain as proof.**

[![CI](https://github.com/tolgastudent8-maker/airlock/actions/workflows/ci.yml/badge.svg)](https://github.com/tolgastudent8-maker/airlock/actions/workflows/ci.yml)

> **Status: work in progress (Stellar Hacks: Full Orbit, Dec 2026).** Built: the Gate and Simulator contracts, the `airlock` commands `propose`, `status`, `cancel`, `launch` and `scan`, and the one-command demo. The table below is copied from the demo's own output (`npm run demo`).

## Live on testnet

From `npm run demo` in a fresh clone (commit `da1c4ef`, 2026-12-15). Fleet: 5 vaults holding 100, 200, 300, 400, 500; upgrader of each is the Gate.

| what | contract ID / tx hash | result |
|---|---|---|
| Gate | [`CAAHPM36VOODUSOL3BYRQQ365FGJAVRYZGANYJCW7JZKCFFSYXYJUYVT`](https://stellar.expert/explorer/testnet/contract/CAAHPM36VOODUSOL3BYRQQ365FGJAVRYZGANYJCW7JZKCFFSYXYJUYVT) | admin: the demo account, minimum delay 20 s |
| Simulator | [`CC7MTCEGO5G655GYNLF45LOOL3MCL7LHYDBHPGWG7YCHQNBAFHDQUGHC`](https://stellar.expert/explorer/testnet/contract/CC7MTCEGO5G655GYNLF45LOOL3MCL7LHYDBHPGWG7YCHQNBAFHDQUGHC) | |
| FAIL launch: version that loses the balance | [`b42e3768…`](https://stellar.expert/explorer/testnet/tx/b42e376817ab531c537ece1426358a52518ee2e34574b99ddb37762009c7032c) | code 100000 (vault 1, check `get` Same); after: all 5 on v1, balances 100–500 |
| FAIL launch: version that cannot be upgraded again | [`2941c363…`](https://stellar.expert/explorer/testnet/tx/2941c363d10b5f6f184c914bc41f27e2f866caf49449c1c95efbec9e0d5968ab) | code 100099 (vault 1, not upgradeable); after: all 5 on v1, balances 100–500 |
| PASS launch: good version, whole fleet | [`893b6d30…`](https://stellar.expert/explorer/testnet/tx/893b6d306c5a0ab649b698bcd276ec19e2e6d660987b3b83111ea2f3e96fdecf) | code 1; after: all 5 on v2, balances 100–500 |
| Fleet PASS: 30 vaults × 3 checks, one transaction (milestone run, Gate `CB453X4D…`) | [`7b43c953…`](https://stellar.expert/explorer/testnet/tx/7b43c953ea12041c0d9dc96ac4586c4eb1d68d474c219e9a3c61e588708456f6) | all 30 vaults upgraded |
| Fleet FAIL: 29 ready vaults + 1 not ready (same Gate) | [`ff5675c5…`](https://stellar.expert/explorer/testnet/tx/ff5675c5ffe7dda2cf8031304b65e504f089d055696f8d00a55ce9b06d014d8d) | code 102998 (vault 30 refused); none of the 30 changed |
| cancel during the waiting period | [`e9c1176f…`](https://stellar.expert/explorer/testnet/tx/e9c1176fe0a8ccbe937d7044da87a65ccb768452401d34a970fdc5c6ec1c95fe) | proposal 4 cancelled |

Proposals: [`9d376b57…`](https://stellar.expert/explorer/testnet/tx/9d376b570f4f1fd55c2020f486a00107465c12df37537b1ed073a0fb306f4e54), [`ed57492e…`](https://stellar.expert/explorer/testnet/tx/ed57492e3b0e3fa57abc5353fca55aadd2820b2adce8d7b8afc64d9a4bd2ac21), [`6844887d…`](https://stellar.expert/explorer/testnet/tx/6844887dc9826e06f285eeb45b78e4e8c7b4bc6a431bcd7b681c7c7ffb12d6e4), [`a5c16587…`](https://stellar.expert/explorer/testnet/tx/a5c1658768e1c0f007d8c6cb207a20b2826fcff8ab7ebeaf6c68223d9ff81fc0). "After" is read by the demo from each vault (`version`, `get`) right after each launch.

> **Reading a FAIL in an explorer.** A FAIL launch is a successful transaction. Because the drill touched the vaults before it was rolled back, the transaction's metadata lists the vaults' entries as "updated", with the same content as before. Read the vault's `version` or its code hash to see that nothing changed.

## How to run

Prerequisites: Rust 1.100.1 with the `wasm32v1-none` target, [Stellar CLI 30.0.1](https://github.com/stellar/stellar-cli/releases/tag/v30.0.1), Node.js 22.18 or newer.

```sh
npm ci
npm run build:contracts   # stellar contract build — must run before the tests and the demo
npm run demo              # testnet, about 3 minutes
```

The demo creates a throwaway testnet account in the Stellar CLI key store and funds it from friendbot. It deploys the Simulator, the Gate and 5 example vaults whose upgrader is the Gate, with a balance in each, then proposes three upgrades to the whole fleet and waits out a 20-second timelock:

1. a version that loses the balance: **FAIL**, every vault still on v1 with its balance;
2. a version that cannot be upgraded again: **FAIL**, nothing changes;
3. a good version: **PASS**, all 5 vaults on v2, balances kept.

For a screen recording, `npm run demo -- --present` runs the same steps with scene titles, a pause after each scene (press Enter), a countdown and fleet tables.

It also cancels a fourth proposal during the waiting period. It prints each step's transaction with an explorer link, reads every vault's version and balance after each launch, and ends with `DEMO PASSED` only if all of that holds. Airlock never sees the account's secret key: transactions are signed by `stellar tx sign`.

Tests:

```sh
cargo test --workspace    # contracts (needs the build above); on Windows-GNU add --exclude oz-vault, see AGENTS.md
npm test                  # command line
```

Agents and step-by-step setup: [AGENTS.md](AGENTS.md).

### Commands

```sh
export AIRLOCK_GATE=C...        # your Gate
export AIRLOCK_SOURCE=alice     # a `stellar keys` identity: the Gate's admin
node cli/src/main.ts propose --targets C...,C... --wasm-hash <hex> --delay 86400 --checks get=same,version=becomes:u32:2
node cli/src/main.ts status --id 1
node cli/src/main.ts launch --id 1
node cli/src/main.ts cancel --id 1
```

`node cli/src/main.ts --help` lists every option. `--json` prints JSON.

## Why

The Stellar Development Foundation's [DeFi security standards](https://stellar.org/blog/ecosystem/stellar-defi-security-standards-and-best-practices) ask for "timelocks on non-urgent privileged changes", so users can see a change coming and exit. The same post lists "an upgrade path that can replace the contract logic users are trusting" among the controls to document. A Soroban upgrade is one call: `update_current_contract_wasm`. Nothing in the protocol makes it wait, and nothing checks that the new code still reads the old data.

Airlock makes both happen on-chain: the wait (the Gate will not launch before the ETA) and the check (the drill runs in the launch transaction itself, not in a script someone may skip).

## How mainnet contracts are upgraded today (`airlock scan`)

```sh
node cli/src/main.ts scan     # mainnet, read-only, no key; about 1 minute
```

`scan` reads every contract upgrade (`executable_update` event) that the public mainnet RPC still keeps, about the last 7 days. For each one it reads how the call reached the contract and who signed for it. For an account that signed, it reads the account's signers from Horizon. It writes per-transaction data to `scan-result.json`. It only reads: no key, no transaction.

Run on 2026-12-15, ledgers 65892764–66013703 (2026-12-08 18:37 to 2026-12-15 18:36 UTC):

| how the upgrade was authorized | transactions | contracts |
|---|---|---|
| an account where one key is enough, calling the contract directly | 9 of 37 (24.3%) | 8 |
| an account that needs several signatures, calling directly | 6 (16.2%) | 6 |
| a contract account (smart wallet or multisig contract), calling directly | 17 (45.9%) | 17 |
| through another contract (for example an `execute` or `batch` function) | 3 (8.1%) | 2 |
| no signature listed (the contract's own rule allowed the call) | 2 (5.4%) | 2 |

37 upgrades, 35 contracts. 18 of the 37 were contract accounts upgrading their own code. There were 21 distinct old→new code changes; 7 went to more than one contract, and the largest went to 9.

In this window, 9 of 37 upgrades went straight to the contract on one key, with nothing in between. That is the case Airlock is for. Read these numbers for what they are:

- They come from one week. A single team upgrading many contracts at once can change them a lot, so run `scan` yourself.
- A contract account counts as one signer. Its own rules (how many keys, any delay) are not read.
- A delay built into the upgraded contract itself, or a key shared off-chain, is not visible.
- Test contracts count like any other. Balances are not measured.
- "One key is enough" is read from Horizon at scan time, not at upgrade time.

`scan` says who authorized an upgrade and how. It does not say any contract is safe or unsafe.

---

## How it works

1. **propose**: the admin announces the target contract(s), the new wasm hash and the checks. A waiting period starts. Anyone can watch the proposal and exit before it lands.
2. **launch**: after the waiting period, one transaction rehearses the upgrade. It reads with the old code, upgrades, reads with the new code, checks the rules, checks that the contract can still be upgraded, and then always rolls back. If the rehearsal passed, the same transaction performs the real upgrade.
3. **fleet**: the same hash goes to many contracts, all or nothing.

Rules per check: `Same` (value must not change), `Becomes(x)` (an intended change, fixed at propose time), `Succeeds` (the call must still work). Checks and expected values are locked at propose time and cannot change before the launch.

A FAIL is not a failed transaction: the launch succeeds, nothing changes on the targets, and the verdict stays on-chain twice, as a `verdict` event and as the proposal's stored status. The verdict code says where the drill stopped:

| code | meaning |
|---|---|
| `1` | PASS |
| `100000 + target × 100 + check` | FAIL at that check of that target (positions start at 0) |
| `… + 98` | the target refused the upgrade during the drill (no permission, unknown wasm hash) |
| `… + 99` | after the upgrade the target could no longer be upgraded |
| `2` | the drill did not return a verdict |

Two ways to hold upgrade rights: **gated** (the target's upgrader is the Gate, so no upgrade can skip the waiting period and the drill) or **signer** (the upgrader is the Gate's admin account, which signs the launch transaction; the target is not changed, but that account can still upgrade without the Gate). Signer mode is `launch --upgrader-signs`. Testnet, on a Gate from an earlier demo run ([`CDIIFAHL…`](https://stellar.expert/explorer/testnet/contract/CDIIFAHLP5PB5BKA5JQ6YHN4OX6KSFDIGARLX2DI7WC3NKJ7KSTXZV6Y)): lost-field version FAIL [`3c21aff0…`](https://stellar.expert/explorer/testnet/tx/3c21aff0e64bdbea0330fa617629c717fa78873a8ebd4060ede402aeebe5a748), good version PASS [`36f8a019…`](https://stellar.expert/explorer/testnet/tx/36f8a019154663e6cf51b4927bbad5e62995d91147342c73ea101028a466d5cb). Targets with an `upgrade(new_wasm_hash, operator)` function, like OpenZeppelin's `Upgradeable`, are called with `WithOperator(..)`.

## Security model

- Only the Gate's admin can `propose`, `cancel` and `launch`. The admin is a Stellar address, so it can be a multisig contract account; we have only tested it with a plain account.
- `launch` fails before the ETA. The ETA is fixed at `propose`: `now + delay`, with `delay` at least the Gate's `min_delay` (set once, at deployment) and at most 90 days.
- The checks and expected values are fixed at `propose`: stored with the proposal (`airlock status` shows them), and their SHA-256 is in the `proposed` event. To weaken them, the admin has to cancel and propose again, which restarts the wait in public.
- In gated mode the target's upgrader is the Gate, so the target cannot be upgraded without the wait and the drill. In signer mode the upgrader account can still upgrade the target directly; Airlock then only adds a public record and the drill when it is used.
- The Gate is not upgradeable. The Simulator holds no state and always returns an error, so everything it does is rolled back.

**Waiting period: our recommendation.** The SDF post asks for a timelock but gives no duration. We suggest at least **48 hours** for contracts that hold user funds, so that users in every time zone have a working day to notice and exit, and longer for changes users cannot undo. This is our suggestion, not an SDF rule. The demo uses 20 seconds only so that it finishes in minutes.

## Similar tools

| tool | wait before upgrade | checks the stored data after the new code | on-chain verdict |
|---|---|---|---|
| OpenZeppelin `Upgradeable` / `Upgrader` | no | no; its docs list "checking for storage consistency" as a check it does not do | no |
| OpenZeppelin [`stellar-upgrader-cli`](https://github.com/OpenZeppelin/stellar-upgrader-cli) | no | no; before the upgrade it checks for a constructor, an `upgrade` function and a higher version number | no |
| OpenZeppelin timelock controller / governance timelock | yes | no | no |
| [`soroban-upgrade-manager`](https://github.com/ogenyialice120/soroban-upgrade-manager) | yes, after a vote | no; its README recommends a separate compatibility check | no |
| **Airlock** | yes | yes, in the launch transaction, against the checks fixed at propose | yes: event and stored status |

A rehearsal like this can also be run off-chain with RPC simulation. What Airlock adds is that it is enforced: the real upgrade cannot happen in a launch unless the drill in that same transaction passed.

## Measured limits

One launch is one transaction, so a fleet must fit one transaction's resources. The Gate enforces: at most **30 targets**, at most **5 checks per target**, and `sum over targets of (2 × checks + 3) ≤ 300`.

| fleet (targets × `Same` checks) | memory used (local, same host) | instructions (local) | testnet launch |
|---|---|---|---|
| 1 × 1 | 6% | 1% | |
| 10 × 3 | 24% | 8% | |
| 30 × 1 | 43% | 15% | |
| 30 × 3 | 74% | 27% (testnet simulation: 114M of 400M) | PASS, 30 vaults upgraded: [`7b43c953…`](https://stellar.expert/explorer/testnet/tx/7b43c953ea12041c0d9dc96ac4586c4eb1d68d474c219e9a3c61e588708456f6) |
| 23 × 5 | 78% | 28% (testnet simulation: 119M) | PASS, 23 vaults: [`cc6299f6…`](https://stellar.expert/explorer/testnet/tx/cc6299f670cc960c8176f00c9158c93928aef8a9b6439a7d1f497e4049163674) |

Percentages are of testnet's per-transaction limits (41,943,040 bytes of memory, 400,000,000 instructions), measured with `cargo test -p airlock-gate measure_launch -- --ignored --nocapture`. Memory is the binding limit. The local meter does not model everything the network does (its own documentation says so); the testnet launches are the proof that these shapes fit.

All or nothing: 29 ready vaults plus 1 vault whose upgrade rights were never given to the Gate → FAIL `102998` (target 29, upgrade refused) and none of the 30 changed: [`ff5675c5…`](https://stellar.expert/explorer/testnet/tx/ff5675c5ffe7dda2cf8031304b65e504f089d055696f8d00a55ce9b06d014d8d).

## Honesty

- Airlock only tests the checks you write. It does not catch every bug. It is **not audited**. Example: the data-losing `vault-v2-lost-field` passes the drill if no check reads the balance (test `lost_field_upgrade_passes_when_no_check_reads_the_balance`).
- Values are compared by their XDR encoding. `Becomes` takes the expected value already XDR-encoded.
- The Gate itself is not upgradeable, on purpose. If you hand upgrade rights to a buggy Gate, you carry that risk.
- **OpenZeppelin dependency pinned to a commit.** The example `oz-vault` uses OpenZeppelin's `Upgradeable` unmodified. The latest crates.io release of OpenZeppelin Stellar Contracts (0.8.0) depends on soroban-sdk 28, while this project uses soroban-sdk 30. We depend on OpenZeppelin's `main` branch pinned to commit `a3725b841f2209cb686e7597258b71e852c928f1` (2026-12-14), which targets soroban-sdk 30. We will move to a crates.io release once one targets soroban-sdk 30.
- Built during the hackathon submission period. Before it started, only idea research and read-only mainnet measurements were done. No product code was written before then.
- Patterns follow OpenZeppelin Stellar Contracts (MIT).

## License

[MIT](LICENSE)
