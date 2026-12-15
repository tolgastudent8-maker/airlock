#![no_std]
//! Types and limits shared by the Airlock Gate and Simulator contracts.
//!
//! # Verdict codes
//!
//! The Simulator always ends its drill with an error, so that every change made
//! during the drill is rolled back. The verdict travels inside that error's code
//! (a contract error carries one `u32`):
//!
//! | code | meaning |
//! |---|---|
//! | `1` | PASS: every target passed every check and can still be upgraded |
//! | `2` | the drill did not finish (the Gate could not read a verdict) |
//! | `100_000 + target * 100 + check` | FAIL: `target` is the position in the proposal's target list, `check` the position in that target's check list |
//! | `... + 98` | FAIL: the target refused the upgrade during the drill (missing permission, unknown wasm hash) |
//! | `... + 99` | FAIL: after the upgrade the target can no longer be upgraded |
use soroban_sdk::{contracttype, Address, Bytes, BytesN, Env, IntoVal, Symbol, Val, Vec};

/// The drill passed.
pub const PASS: u32 = 1;
/// The drill did not return a verdict.
pub const DRILL_ABORTED: u32 = 2;
/// Base of every FAIL code.
pub const FAIL_BASE: u32 = 100_000;
/// Check slot used when the target refused the upgrade during the drill.
pub const CHECK_UPGRADE_REFUSED: u32 = 98;
/// Check slot used when the new code can no longer be upgraded.
pub const CHECK_NOT_UPGRADEABLE: u32 = 99;

/// Most targets in one proposal.
pub const MAX_TARGETS: u32 = 30;
/// Most checks per target.
pub const MAX_CHECKS_PER_TARGET: u32 = 5;
/// Most drill work in one proposal: every target costs `2 * checks + 3` units
/// (reads before and after, two upgrade calls, one real upgrade). The heaviest
/// shapes these limits allow (30 targets x 3 checks, 23 x 5) were launched on
/// testnet in one transaction each. Measured locally on the same host, they use
/// 74-78% of a transaction's memory and 27-28% of its instructions (test
/// `measure_launch_resources`). Memory is the binding limit.
pub const MAX_DRILL_COST: u32 = 300;

// Check positions must never reach the special slots 98 and 99.
const _: () = assert!(MAX_CHECKS_PER_TARGET < CHECK_UPGRADE_REFUSED);

/// FAIL code for `check` of `target`.
pub fn fail_code(target: u32, check: u32) -> u32 {
    FAIL_BASE + target * 100 + check
}

/// `(target, check)` of a FAIL code, or `None` for PASS and other codes.
pub fn decode_fail(code: u32) -> Option<(u32, u32)> {
    if code < FAIL_BASE {
        return None;
    }
    let rest = code - FAIL_BASE;
    Some((rest / 100, rest % 100))
}

/// What a check expects from the value it reads.
#[contracttype]
#[derive(Clone, Debug)]
pub enum Rule {
    /// The value must be the same before and after the upgrade.
    Same,
    /// After the upgrade the value must equal this one (an intended change),
    /// given as the XDR encoding of the expected `ScVal`. Values are compared
    /// in that encoding, so the expected value is stored in it as well.
    Becomes(Bytes),
    /// After the upgrade the call must succeed; its value is not compared.
    Succeeds,
}

/// A read-only call made on a target during the drill.
#[contracttype]
#[derive(Clone, Debug)]
pub struct Check {
    pub func: Symbol,
    pub args: Vec<Val>,
    pub rule: Rule,
}

/// How the target's `upgrade` function is called.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CallStyle {
    /// `upgrade(new_wasm_hash)`
    Plain,
    /// `upgrade(new_wasm_hash, operator)`, as in OpenZeppelin's `Upgradeable`.
    WithOperator(Address),
}

/// Arguments for the target's `upgrade` call.
pub fn upgrade_args(e: &Env, new_wasm_hash: &BytesN<32>, style: &CallStyle) -> Vec<Val> {
    let mut args = Vec::new(e);
    args.push_back(new_wasm_hash.into_val(e));
    if let CallStyle::WithOperator(operator) = style {
        args.push_back(operator.into_val(e));
    }
    args
}

/// Drill work of a proposal, in the units of [`MAX_DRILL_COST`].
pub fn drill_cost(checks: &Vec<Vec<Check>>) -> u32 {
    checks
        .iter()
        .map(|list| 2 * list.len() + 3)
        .fold(0u32, |sum, cost| sum.saturating_add(cost))
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{symbol_short, vec};

    #[test]
    fn fail_codes_round_trip() {
        assert_eq!(fail_code(0, 0), 100_000);
        assert_eq!(fail_code(29, CHECK_NOT_UPGRADEABLE), 102_999);
        assert_eq!(decode_fail(fail_code(7, 3)), Some((7, 3)));
        assert_eq!(decode_fail(PASS), None);
        assert_eq!(decode_fail(DRILL_ABORTED), None);
    }

    #[test]
    fn drill_cost_counts_every_target() {
        let e = Env::default();
        let c = Check {
            func: symbol_short!("get"),
            args: Vec::new(&e),
            rule: Rule::Same,
        };
        let checks = vec![&e, vec![&e, c.clone(), c.clone()], Vec::new(&e)];
        assert_eq!(drill_cost(&checks), (2 * 2 + 3) + 3);
    }

    #[test]
    fn upgrade_args_follow_the_call_style() {
        let e = Env::default();
        let h = BytesN::from_array(&e, &[7; 32]);
        assert_eq!(upgrade_args(&e, &h, &CallStyle::Plain).len(), 1);
        let op = Address::from_str(
            &e,
            "CA4CZ5VMOZYWOXMJDRBE7DWEPTM5EJ2IMUIQMUGRIT7VBYWCAFS7IPPQ",
        );
        assert_eq!(upgrade_args(&e, &h, &CallStyle::WithOperator(op)).len(), 2);
    }
}
