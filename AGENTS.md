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

## Known traps

- **Build wasm with `stellar contract build`, not `cargo build --target wasm32v1-none`.** soroban-sdk 30 rejects the plain cargo build. Tests read the built `.wasm` files with `include_bytes!`, so they fail until `stellar contract build` has run.
- **Windows with the GNU toolchain:** `cargo test` cannot link the OpenZeppelin crates as native libraries ("export ordinal too large"). Run `cargo test --workspace --exclude oz-vault` there. CI runs on Linux and tests everything. The wasm build is not affected.
- **Drill transactions need tuning after simulation** (see `cli/src/tx.ts`). Simulation reports `write_bytes = 0`, because the drill's writes are rolled back, and it does not record `require_auth` calls inside the rolled-back drill. The CLI raises `write_bytes` and the resource fee, and it adds the source-account auth entries itself. If you call the contracts with plain `stellar contract invoke`, drill transactions fail on-chain with `ResourceLimitExceeded`.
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
cli/                          `airlock` command line (TypeScript, run by Node directly)
scripts/                      build helpers
```
