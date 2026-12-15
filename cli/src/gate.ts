// The Gate contract's operations, on top of `Chain`.
import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { Chain, SimulationError, type Sent } from './chain.ts';
import {
  PASS,
  decodeProposal,
  encodeCallStyle,
  encodeChecks,
  encodeHash,
  encodeTargets,
  upgradeArgs,
  type CallStyle,
  type CheckSpec,
  type Proposal,
} from './scval.ts';
import { adminUpgraderLaunchAuth } from './tx.ts';

/** `GateError` codes of the contract (contracts/gate/src/lib.rs). */
export const GATE_ERRORS: Record<number, string> = {
  1: 'MinDelayTooLong',
  2: 'DelayTooShort: the delay is below the Gate minimum',
  3: 'DelayTooLong: the delay is above 90 days',
  4: 'NoTargets',
  5: 'TooManyTargets: at most 30',
  6: 'DuplicateTarget',
  7: 'InvalidTarget: the Gate and its Simulator cannot be targets',
  8: 'ChecksMismatch',
  9: 'TooManyChecks: at most 5 per target',
  10: 'DrillTooHeavy: the drill would not fit in one transaction',
  11: 'UnknownProposal',
  12: 'NotPending: the proposal was already launched, failed or cancelled',
  13: 'TooEarly: the waiting period has not ended',
};

/** Turns a Gate error from simulation into a readable error; rethrows anything else. */
function explained<T>(promise: Promise<T>): Promise<T> {
  return promise.catch((err: unknown) => {
    if (err instanceof SimulationError && err.contractCode !== null && GATE_ERRORS[err.contractCode]) {
      throw new Error(`the Gate refused: ${GATE_ERRORS[err.contractCode]}`);
    }
    throw err;
  });
}

const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: 'u64' });

export interface ProposeInput {
  targets: string[];
  wasmHash: string;
  checks: CheckSpec[];
  callStyle: CallStyle;
  delaySeconds: number;
}

export class Gate {
  readonly chain: Chain;
  readonly id: string;

  constructor(chain: Chain, id: string) {
    this.chain = chain;
    this.id = id;
  }

  async propose(input: ProposeInput): Promise<{ id: bigint; tx: Sent }> {
    const args = [
      encodeTargets(input.targets),
      encodeHash(input.wasmHash),
      encodeChecks(input.checks, input.targets.length),
      encodeCallStyle(input.callStyle),
      u64(input.delaySeconds),
    ];
    const tx = await explained(this.chain.invoke(this.id, 'propose', args));
    return { id: BigInt(scValToNative(tx.returnValue as xdr.ScVal) as bigint), tx };
  }

  async get(id: bigint): Promise<Proposal> {
    return decodeProposal(await explained(this.chain.read(this.id, 'get', [u64(id)])));
  }

  cancel(id: bigint): Promise<Sent> {
    return explained(this.chain.invoke(this.id, 'cancel', [u64(id)]));
  }

  /**
   * Launches a proposal; returns the verdict code (1 = PASS) and the transaction.
   *
   * `upgraderSigns`: the targets' upgrader is the signing account itself (signer
   * mode), which is also the Gate's admin. Simulation does not record signatures
   * needed inside the rolled-back drill, so the auth entry is built here: `launch`
   * with two `upgrade` calls per target under it for the drill, and one more per
   * target when the drill passes and the real upgrade follows.
   */
  async launch(id: bigint, options: { upgraderSigns?: boolean } = {}): Promise<{ code: number; tx: Sent }> {
    const args = [u64(id)];
    if (!options.upgraderSigns) {
      const tx = await explained(this.chain.invoke(this.id, 'launch', args, { drill: true }));
      return { code: Number(scValToNative(tx.returnValue as xdr.ScVal)), tx };
    }
    const proposal = await this.get(id);
    const auth = (perTarget: number) => [
      adminUpgraderLaunchAuth(this.id, args, proposal.targets, upgradeArgs(proposal.newWasmHash, proposal.callStyle), perTarget),
    ];
    const expected = Number(scValToNative((await explained(this.chain.dryRunWithAuth(this.id, 'launch', args, auth(2)))) as xdr.ScVal));
    const tx = await explained(this.chain.invokeWithAuth(this.id, 'launch', args, auth(expected === PASS ? 3 : 2), { drill: true }));
    return { code: Number(scValToNative(tx.returnValue as xdr.ScVal)), tx };
  }
}
