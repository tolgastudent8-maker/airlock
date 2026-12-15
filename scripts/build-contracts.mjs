// Builds every contract to wasm with the Stellar CLI. Must run before `cargo test`:
// tests load the built `.wasm` files with `include_bytes!`.
// (`cargo build --target wasm32v1-none` is not enough with soroban-sdk 30.)
import { spawnSync } from 'node:child_process';

const r = spawnSync('stellar', ['contract', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (r.error) {
  console.error(`could not run "stellar": ${r.error.message}. Install Stellar CLI 30.0.1.`);
  process.exit(1);
}
process.exit(r.status ?? 1);
