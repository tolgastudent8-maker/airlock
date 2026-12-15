#![no_std]
//! Airlock Simulator: rehearses an upgrade and always rolls it back.
//!
//! The Gate calls [`Simulator::drill`] with `try_invoke_contract`. The drill
//! always returns an error, so the host undoes every change it made, and the
//! Gate reads the verdict from the error code (see `airlock_types`).
//!
//! The Simulator keeps no state and anyone may call it: whatever it does is
//! rolled back. It can only upgrade a target during a drill when the target's
//! upgrader has authorized that call, which in gated mode only the Gate does.
//!
//! Steps, for all targets together:
//! 1. read every `Same` check with the old code;
//! 2. upgrade every target to the new code;
//! 3. per target, in order: run every check with the new code, then call
//!    `upgrade` again with the same hash to see that the new code can still be
//!    upgraded;
//! 4. return the verdict as an error.
use airlock_types::{
    fail_code, upgrade_args, CallStyle, Check, Rule, CHECK_NOT_UPGRADEABLE, CHECK_UPGRADE_REFUSED,
    PASS,
};
use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{contract, contractimpl, Address, BytesN, Env, Error, Symbol, Val, Vec};

#[contract]
pub struct Simulator;

#[contractimpl]
impl Simulator {
    /// Rehearses the upgrade. Never returns `Ok`: the error code is the verdict.
    pub fn drill(
        e: Env,
        targets: Vec<Address>,
        new_wasm_hash: BytesN<32>,
        checks: Vec<Vec<Check>>,
        call_style: CallStyle,
    ) -> Result<(), Error> {
        Err(Error::from_contract_error(run(
            &e,
            &targets,
            &new_wasm_hash,
            &checks,
            &call_style,
        )))
    }
}

fn run(
    e: &Env,
    targets: &Vec<Address>,
    new_wasm_hash: &BytesN<32>,
    checks: &Vec<Vec<Check>>,
    call_style: &CallStyle,
) -> u32 {
    let upgrade = Symbol::new(e, "upgrade");
    let args = upgrade_args(e, new_wasm_hash, call_style);

    // 1. Old code: remember what `Same` checks read.
    let mut before: Vec<Vec<Val>> = Vec::new(e);
    for (t, target) in targets.iter().enumerate() {
        let mut row = Vec::new(e);
        for (c, check) in checks.get_unchecked(t as u32).iter().enumerate() {
            let value = match check.rule {
                Rule::Same => match read(e, &target, &check) {
                    Some(v) => v,
                    None => return fail_code(t as u32, c as u32),
                },
                _ => Val::VOID.to_val(),
            };
            row.push_back(value);
        }
        before.push_back(row);
    }

    // 2. Upgrade every target.
    for (t, target) in targets.iter().enumerate() {
        if !call_ok(e, &target, &upgrade, &args) {
            return fail_code(t as u32, CHECK_UPGRADE_REFUSED);
        }
    }

    // 3. New code: run the checks, then try to upgrade once more.
    for (t, target) in targets.iter().enumerate() {
        let row = before.get_unchecked(t as u32);
        for (c, check) in checks.get_unchecked(t as u32).iter().enumerate() {
            let after = read(e, &target, &check);
            let ok = match (&check.rule, after) {
                (_, None) => false,
                (Rule::Succeeds, Some(_)) => true,
                (Rule::Same, Some(v)) => row.get_unchecked(c as u32).to_xdr(e) == v.to_xdr(e),
                (Rule::Becomes(expected), Some(v)) => *expected == v.to_xdr(e),
            };
            if !ok {
                return fail_code(t as u32, c as u32);
            }
        }
        if !call_ok(e, &target, &upgrade, &args) {
            return fail_code(t as u32, CHECK_NOT_UPGRADEABLE);
        }
    }
    PASS
}

/// The value a check reads, or `None` if the call fails.
fn read(e: &Env, target: &Address, check: &Check) -> Option<Val> {
    match e.try_invoke_contract::<Val, Error>(target, &check.func, check.args.clone()) {
        Ok(Ok(v)) => Some(v),
        _ => None,
    }
}

fn call_ok(e: &Env, target: &Address, func: &Symbol, args: &Vec<Val>) -> bool {
    matches!(
        e.try_invoke_contract::<(), Error>(target, func, args.clone()),
        Ok(Ok(()))
    )
}

#[cfg(test)]
mod test;
