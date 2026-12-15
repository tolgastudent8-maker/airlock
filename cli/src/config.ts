// Network settings. Only testnet is supported: Airlock never writes to mainnet.
import { Networks } from '@stellar/stellar-sdk';

export interface NetworkConfig {
  rpcUrl: string;
  passphrase: string;
}

export const TESTNET: NetworkConfig = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: Networks.TESTNET,
};

export const EXPLORER_TX = 'https://stellar.expert/explorer/testnet/tx/';
export const EXPLORER_CONTRACT = 'https://stellar.expert/explorer/testnet/contract/';

/** Reads `STELLAR_RPC_URL` / `STELLAR_NETWORK_PASSPHRASE`; refuses anything but testnet. */
export function networkFromEnv(env: NodeJS.ProcessEnv = process.env): NetworkConfig {
  const passphrase = env.STELLAR_NETWORK_PASSPHRASE || TESTNET.passphrase;
  if (passphrase !== Networks.TESTNET) {
    throw new Error('only testnet is supported (STELLAR_NETWORK_PASSPHRASE must be the testnet passphrase)');
  }
  return { rpcUrl: env.STELLAR_RPC_URL || TESTNET.rpcUrl, passphrase };
}
