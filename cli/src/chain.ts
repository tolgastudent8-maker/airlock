// Talking to the network: simulate, tune, sign (through the Stellar CLI), send, wait.
import {
  Address,
  Contract,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { randomBytes } from 'node:crypto';
import type { NetworkConfig } from './config.ts';
import type { Signer } from './signer.ts';
import { drillResourcePlan } from './tx.ts';

const BASE_FEE = '1000';

export interface Sent {
  hash: string;
  ledger: number;
  returnValue?: xdr.ScVal;
}

export interface SubmitOptions {
  /** Raise write bytes and the resource fee after simulation (a drill writes nothing that simulation counts). */
  drill?: boolean;
}

/** A failed simulation, with the contract error code when there is one. */
export class SimulationError extends Error {
  readonly contractCode: number | null;
  constructor(message: string) {
    const m = /Error\(Contract, #(\d+)\)/.exec(message);
    super(message);
    this.contractCode = m ? Number(m[1]) : null;
  }
}

/**
 * Runs `fn`, retrying up to `attempts` times when the error message matches
 * `transient`. On 2026-12-15 the public testnet RPC once answered "Account not
 * found" for a funded account in the middle of a demo run; the next call worked.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  transient: RegExp,
  attempts = 4,
  waitMs = 2000,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts || !transient.test((err as Error).message)) throw err;
      await sleep(waitMs * i);
    }
  }
}

export class Chain {
  readonly server: rpc.Server;
  readonly network: NetworkConfig;
  readonly signer: Signer;

  constructor(network: NetworkConfig, signer: Signer) {
    this.network = network;
    this.signer = signer;
    this.server = new rpc.Server(network.rpcUrl, { allowHttp: network.rpcUrl.startsWith('http://') });
  }

  get source(): string {
    return this.signer.publicKey;
  }

  private async build(op: xdr.Operation): Promise<Transaction> {
    const account = await withRetry(() => this.server.getAccount(this.source), /Account not found/);
    return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.network.passphrase })
      .addOperation(op)
      .setTimeout(120)
      .build();
  }

  private async simulate(tx: Transaction): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new SimulationError(sim.error);
    if (rpc.Api.isSimulationRestore(sim)) {
      throw new Error('some ledger entries are archived; restore them first (stellar contract restore)');
    }
    return sim;
  }

  /** Simulates a read-only call and returns its value. Sends nothing. */
  async read(contractId: string, fn: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
    const sim = await this.simulate(await this.build(new Contract(contractId).call(fn, ...args)));
    if (!sim.result) throw new Error(`${fn} returned no value`);
    return sim.result.retval;
  }

  /** Simulates an operation; returns the value it would return. Sends nothing. */
  async dryRun(op: xdr.Operation): Promise<xdr.ScVal | undefined> {
    return (await this.simulate(await this.build(op))).result?.retval;
  }

  /** Simulates, tunes, signs, sends and waits for one operation. */
  async submit(op: xdr.Operation, options: SubmitOptions = {}): Promise<Sent> {
    const tx = await this.build(op);
    const sim = await this.simulate(tx);
    if (options.drill) {
      const data = sim.transactionData.build();
      const plan = drillResourcePlan({
        writeBytes: data.resources.writeBytes,
        resourceFee: BigInt(sim.minResourceFee),
        readWriteEntries: data.resources.footprint.readWrite.length,
      });
      sim.transactionData.setResources(data.resources.instructions, data.resources.diskReadBytes, plan.writeBytes);
      sim.transactionData.setResourceFee(plan.resourceFee);
      sim.minResourceFee = plan.resourceFee.toString();
    }
    const prepared = rpc.assembleTransaction(tx, sim).build();
    const signed = TransactionBuilder.fromXDR(this.signer.sign(prepared.toXDR()), this.network.passphrase);
    const sent = await this.server.sendTransaction(signed);
    if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
      throw new Error(`the network did not accept the transaction (${sent.status}) ${sent.hash}`);
    }
    const done = await this.server.pollTransaction(sent.hash, { attempts: 60 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`transaction ${sent.hash} ended with ${done.status}`);
    }
    return { hash: sent.hash, ledger: done.ledger, returnValue: done.returnValue };
  }

  /** Calls a contract function in a transaction. */
  invoke(contractId: string, fn: string, args: xdr.ScVal[], options?: SubmitOptions): Promise<Sent> {
    return this.submit(new Contract(contractId).call(fn, ...args), options);
  }

  /** Calls a contract function with auth entries given up front (enforcing simulation). */
  invokeWithAuth(contractId: string, fn: string, args: xdr.ScVal[], auth: xdr.SorobanAuthorizationEntry[], options?: SubmitOptions): Promise<Sent> {
    return this.submit(Operation.invokeContractFunction({ contract: contractId, function: fn, args, auth }), options);
  }

  /** Same as `invokeWithAuth`, simulated only. */
  dryRunWithAuth(contractId: string, fn: string, args: xdr.ScVal[], auth: xdr.SorobanAuthorizationEntry[]): Promise<xdr.ScVal | undefined> {
    return this.dryRun(Operation.invokeContractFunction({ contract: contractId, function: fn, args, auth }));
  }

  /** Uploads wasm code; returns its hash (hex) and the transaction. */
  async uploadWasm(wasm: Buffer): Promise<{ hash: string; tx: Sent }> {
    const tx = await this.submit(Operation.uploadContractWasm({ wasm }));
    if (!tx.returnValue) throw new Error('upload returned no hash');
    return { hash: Buffer.from(scValToNative(tx.returnValue) as Uint8Array).toString('hex'), tx };
  }

  /** Deploys a contract from uploaded wasm, running its constructor; returns its address. */
  async deploy(wasmHashHex: string, constructorArgs: xdr.ScVal[]): Promise<{ id: string; tx: Sent }> {
    const tx = await this.submit(
      Operation.createCustomContract({
        address: Address.fromString(this.source),
        wasmHash: Buffer.from(wasmHashHex, 'hex'),
        salt: randomBytes(32),
        constructorArgs,
      }),
    );
    if (!tx.returnValue) throw new Error('deploy returned no address');
    return { id: String(scValToNative(tx.returnValue)), tx };
  }
}
