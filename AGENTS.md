# AGENTS.md

Instructions for a coding agent (or a person) setting this repository up from scratch.

## Requirements

| tool | version | check |
|---|---|---|
| Rust | 1.100.1, target `wasm32v1-none` | `rustup target list --installed` shows `wasm32v1-none` |
| Stellar CLI | 30.0.1 | `stellar --version` |
| Node.js | 22.18 or newer (runs `.ts` files directly) | `node --version` |

## Build and test, in this order

```sh
npm ci
stellar contract build        # or: npm run build:contracts
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
npm run typecheck
npm test
```

Expected: every command exits 0. `cargo test` prints `test result: ok` for each crate. `npm test` reports `fail 0`.

## Demo on testnet

```sh
npm run demo
```

Expected: about 3 minutes, about 30 transactions, last lines `DEMO PASSED: ...` and `wrote demo-result.json`, exit code 0. It needs network access to `soroban-testnet.stellar.org` and friendbot. Set `AIRLOCK_SOURCE=<identity>` to use an existing funded `stellar keys` identity instead of creating `airlock-demo-<timestamp>`. Optional: `AIRLOCK_DEMO_FLEET` (vaults, default 5), `AIRLOCK_DEMO_DELAY` (timelock seconds, default 20).

## Mainnet report (read-only)

```sh
node cli/src/main.ts scan
```

Expected: progress lines on stderr, then a table of upgrade routes and a "What it cannot see" list, exit code 0, and `scan-result.json` written. No key is used. The public RPC rate-limits (HTTP 429); `scan` waits and retries. Override the endpoints with `AIRLOCK_SCAN_RPC_URL` and `AIRLOCK_SCAN_HORIZON_URL`.

## Known traps

- **Build wasm with `stellar contract build`, not `cargo build --target wasm32v1-none`.** soroban-sdk 30 rejects the plain cargo build. Tests read the built `.wasm` files with `include_bytes!`, so they fail until `stellar contract build` has run.
- **Windows with the GNU toolchain:** `cargo test` cannot link the OpenZeppelin crates as native libraries ("export ordinal too large"). Run `cargo test --workspace --exclude oz-vault` there. CI runs on Linux and tests everything. The wasm build is not affected.
- **Drill transactions need tuning after simulation** (see `cli/src/tx.ts`). Simulation reports `write_bytes = 0`, because the drill's writes are rolled back, and it does not record `require_auth` calls inside the rolled-back drill. The CLI raises `write_bytes` and the resource fee, and in signer mode it adds the auth entry itself: `launch` with the `upgrade` calls nested under it (separate entries are rejected when the admin is also the upgrader). If you call the contracts with plain `stellar contract invoke`, drill transactions fail on-chain with `ResourceLimitExceeded`.
- Testnet only. Nothing in this repository writes to mainnet. `airlock scan` only reads mainnet.
- Never put a secret key in a file. Use `stellar keys` identity names.

## Layout

```
contracts/types               types, limits and verdict codes shared by Gate and Simulator
contracts/simulator           drill: rehearses the upgrade, always rolls back, verdict in the error code
contracts/gate                propose / cancel / launch, timelock, stored status, events
examples/vault-v1             example vault: admin-gated set, upgrader-gated upgrade
examples/vault-v2-good        same layout, version 2 (drill passes)
examples/vault-v2-lost-field  reads a different storage key: balance reads 0 (drill must fail)
examples/vault-v2-no-upgrade  no upgrade function (drill must fail)
examples/oz-vault             OpenZeppelin Upgradeable, unmodified
cli/src/chain.ts              simulate, tune, sign (via `stellar tx sign`), send, wait
cli/src/gate.ts               Gate operations: propose, get, cancel, launch
cli/src/scval.ts              encoding of checks, call styles, proposals, verdict codes
cli/src/commands.ts           the `airlock` commands; cli/src/main.ts is the entry point
cli/src/scan.ts               `airlock scan`: read-only mainnet report, retries on HTTP 429
scripts/demo.mjs              one-command testnet demo
scripts/build-contracts.mjs   runs `stellar contract build`
```
