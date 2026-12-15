// Signing through the Stellar CLI key store. Airlock never reads, stores or prints
// a secret key: it hands the unsigned transaction to `stellar tx sign` and gets the
// signed transaction back.
import { spawnSync } from 'node:child_process';
import type { NetworkConfig } from './config.ts';

export interface Signer {
  /** Public key (G...) of the signing account. */
  publicKey: string;
  /** Signs a base64 transaction envelope and returns the signed envelope. */
  sign(envelopeXdr: string): string;
}

function stellar(args: string[], input?: string): string {
  const r = spawnSync('stellar', args, { input, encoding: 'utf8', windowsHide: true });
  if (r.error) throw new Error(`could not run the Stellar CLI ("stellar"): ${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`stellar ${args[0]} ${args[1]} failed: ${(r.stderr || '').trim().split('\n').pop()}`);
  }
  return r.stdout.trim();
}

/** A signer backed by a `stellar keys` identity, referred to by name. */
export function identitySigner(name: string, network: NetworkConfig): Signer {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error(`"${name}" is not a stellar keys identity name`);
  const publicKey = stellar(['keys', 'address', name]);
  return {
    publicKey,
    sign: (envelopeXdr) =>
      stellar(
        ['tx', 'sign', '--sign-with-key', name, '--rpc-url', network.rpcUrl, '--network-passphrase', network.passphrase],
        envelopeXdr,
      ),
  };
}

/** Creates a new identity and funds it from the testnet friendbot. */
export function generateFundedIdentity(name: string, network: NetworkConfig): Signer {
  stellar(['keys', 'generate', name, '--rpc-url', network.rpcUrl, '--network-passphrase', network.passphrase, '--fund']);
  return identitySigner(name, network);
}
