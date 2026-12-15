// Transaction tuning for drill transactions.
//
// Two facts measured on testnet (2026-12-15) shape this module:
//
// 1. Write bytes. `simulateTransaction` reports `write_bytes = 0` for a drill,
//    because every write inside the drill is rolled back. The network still
//    charges the read-write footprint entries, and a drill sent with the simulated
//    value fails with `ResourceLimitExceeded`. So we raise `write_bytes` and the
//    resource fee after simulation.
// 2. Auth. In recording mode, simulation does not record `require_auth` calls
//    made inside a call that is later rolled back. When the target's upgrader is
//    the transaction's source account, we add the auth entries ourselves and
//    simulate again in enforcing mode.
import { Address, xdr } from '@stellar/stellar-sdk';

/** Upper bound for `write_bytes` per transaction on testnet (`tx_max_write_bytes`). */
export const TX_MAX_WRITE_BYTES = 132_096;
/** Bytes reserved per read-write footprint entry (a vault instance entry measured 140 bytes). */
export const WRITE_BYTES_PER_RW_ENTRY = 1_024;
/** Lowest resource fee we send for a drill, in stroops. Unused refundable fee is returned. */
export const MIN_DRILL_RESOURCE_FEE = 2_000_000n;

export interface ResourcePlan {
  writeBytes: number;
  resourceFee: bigint;
}

/**
 * Resources to send for a drill transaction, given what simulation returned.
 * The resource fee is the larger of 3x the simulated fee and MIN_DRILL_RESOURCE_FEE:
 * a real upgrade inside `launch` can add rent that a fixed lower fee did not cover
 * (measured: 585,450 stroops needed vs 294,078 available).
 */
export function drillResourcePlan(sim: {
  writeBytes: number;
  resourceFee: bigint;
  readWriteEntries: number;
}): ResourcePlan {
  if (!Number.isInteger(sim.readWriteEntries) || sim.readWriteEntries < 0) {
    throw new RangeError(`readWriteEntries must be a non-negative integer, got ${sim.readWriteEntries}`);
  }
  const wanted = Math.max(sim.writeBytes, sim.readWriteEntries * WRITE_BYTES_PER_RW_ENTRY);
  const writeBytes = Math.min(wanted, TX_MAX_WRITE_BYTES);
  const tripled = sim.resourceFee * 3n;
  const resourceFee = tripled > MIN_DRILL_RESOURCE_FEE ? tripled : MIN_DRILL_RESOURCE_FEE;
  return { writeBytes, resourceFee };
}

/**
 * Auth entries that let the transaction's source account authorize `upgrade`
 * calls made deep inside the drill (Gate -> Simulator -> target).
 *
 * `count` per target: 2 for the drill (upgrade + "can it still upgrade?"),
 * plus 1 when the launch is expected to pass and perform the real upgrade.
 */
export function sourceAccountUpgradeAuth(target: string, upgradeArgs: xdr.ScVal[], count: number): xdr.SorobanAuthorizationEntry[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`count must be a positive integer, got ${count}`);
  }
  return Array.from({ length: count }, () => sourceAccountCallAuth(target, 'upgrade', upgradeArgs));
}

/** One auth entry: the transaction's source account authorizes `contract.fn(args)`. */
export function sourceAccountCallAuth(contract: string, fn: string, args: xdr.ScVal[]): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: invocation(contract, fn, args),
  });
}

function invocation(contract: string, fn: string, args: xdr.ScVal[], subInvocations: xdr.SorobanAuthorizedInvocation[] = []): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(contract).toScAddress(),
        functionName: fn,
        args,
      }),
    ),
    subInvocations,
  });
}

/**
 * Signer mode with the Gate's admin as the targets' upgrader: one auth entry for
 * `gate.launch(id)` whose sub-invocations are the `upgrade` calls the launch makes
 * (`perTarget` per target). Measured on testnet (2026-12-15): when the same account
 * authorizes `launch`, separate entries for the nested `upgrade` calls are rejected
 * (verdict 98); nested under `launch` they are accepted.
 */
export function adminUpgraderLaunchAuth(
  gate: string,
  launchArgs: xdr.ScVal[],
  targets: string[],
  upgradeArgs: xdr.ScVal[],
  perTarget: number,
): xdr.SorobanAuthorizationEntry {
  if (!Number.isInteger(perTarget) || perTarget < 1) {
    throw new RangeError(`perTarget must be a positive integer, got ${perTarget}`);
  }
  const upgrades = targets.flatMap((t) => Array.from({ length: perTarget }, () => invocation(t, 'upgrade', upgradeArgs)));
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: invocation(gate, 'launch', launchArgs, upgrades),
  });
}
