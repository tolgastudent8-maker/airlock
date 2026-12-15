# Airlock

**Airlock announces an upgrade to a live Stellar contract and makes it wait in public, then rehearses it on the real stored data in one transaction. If the rehearsal passes, the upgrade goes through. If it fails, nothing changes and the rejection stays on-chain as proof.**

[![CI](https://github.com/tolgastudent8-maker/airlock/actions/workflows/ci.yml/badge.svg)](https://github.com/tolgastudent8-maker/airlock/actions/workflows/ci.yml)

> **Status: work in progress (Stellar Hacks: Full Orbit, Dec 2026).** The Gate and Simulator contracts are in `contracts/` with their tests. The `airlock` commands and the one-command demo are not in this repository yet. The table below is filled from the demo's own output once it exists. Nothing here is a placeholder for a claim. If a row is empty, that part is not built yet.

## Live on testnet

| what | contract ID / tx hash | link |
|---|---|---|
| Gate | _not deployed yet_ | |
| Simulator | _not deployed yet_ | |
| PASS launch (fleet upgraded) | _not run yet_ | |
| FAIL launch (data loss caught) | _not run yet_ | |
| FAIL launch (would become non-upgradeable) | _not run yet_ | |

## How to run

Prerequisites: Rust 1.100.1 with the `wasm32v1-none` target, [Stellar CLI 30.0.1](https://github.com/stellar/stellar-cli/releases/tag/v30.0.1), Node.js 22.18 or newer.

```sh
npm ci
npm run build:contracts   # stellar contract build — must run before the tests
cargo test --workspace
npm test
```

Agents and step-by-step setup: [AGENTS.md](AGENTS.md).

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

Two ways to hold upgrade rights: **gated** (the target's upgrader is the Gate, so no upgrade can skip the waiting period and the drill) or **signer** (the upgrader is an account that signs the launch transaction; the target is not changed). Targets with an `upgrade(new_wasm_hash, operator)` function, like OpenZeppelin's `Upgradeable`, are called with `WithOperator(..)`.

## Measured limits

_Filled in from measurements with the final Gate. A prototype on testnet fit 42 targets × 3 checks in one transaction. Transaction memory was the limit, not CPU._

## Honesty

- Airlock only tests the checks you write. It does not catch every bug. It is **not audited**. Example: the data-losing `vault-v2-lost-field` passes the drill if no check reads the balance (test `lost_field_upgrade_passes_when_no_check_reads_the_balance`).
- Values are compared by their XDR encoding. `Becomes` takes the expected value already XDR-encoded.
- The Gate itself is not upgradeable, on purpose. If you hand upgrade rights to a buggy Gate, you carry that risk.
- **OpenZeppelin dependency pinned to a commit.** The example `oz-vault` uses OpenZeppelin's `Upgradeable` unmodified. The latest crates.io release of OpenZeppelin Stellar Contracts (0.8.0) depends on soroban-sdk 28, while this project uses soroban-sdk 30. We depend on OpenZeppelin's `main` branch pinned to commit `a3725b841f2209cb686e7597258b71e852c928f1` (2026-12-14), which targets soroban-sdk 30. We will move to a crates.io release once one targets soroban-sdk 30.
- Built during the hackathon submission period. Before it started, only idea research and read-only mainnet measurements were done. No product code was written before then.
- Patterns follow OpenZeppelin Stellar Contracts (MIT).

## License

[MIT](LICENSE)
