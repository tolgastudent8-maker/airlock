#![no_std]
//! Example vault that uses OpenZeppelin's `Upgradeable` exactly as documented
//! (https://docs.openzeppelin.com/stellar-contracts/utils/upgradeable), unmodified.
//!
//! `upgrade(new_wasm_hash, operator)`: `operator` must hold the `manager` role and sign.
//! Airlock calls it with `CallStyle::WithOperator(..)`.
use soroban_sdk::{contract, contractimpl, symbol_short, Address, BytesN, Env, Symbol, Vec};
use stellar_access::access_control::{grant_role_no_auth, set_admin, AccessControl};
use stellar_contract_utils::upgradeable::{self as upgradeable, Upgradeable};
use stellar_macros::{only_admin, only_role};

#[contract]
pub struct OzVault;

#[contractimpl]
impl OzVault {
    pub fn __constructor(e: &Env, admin: Address, manager: Address) {
        set_admin(e, &admin);
        grant_role_no_auth(e, &manager, &Symbol::new(e, "manager"), &admin);
    }

    #[only_admin]
    pub fn set(e: &Env, balance: i128) {
        e.storage().instance().set(&symbol_short!("bal"), &balance);
    }

    pub fn get(e: &Env) -> i128 {
        e.storage()
            .instance()
            .get(&symbol_short!("bal"))
            .unwrap_or(0)
    }

    pub fn version(_e: &Env) -> u32 {
        1
    }
}

#[contractimpl]
impl Upgradeable for OzVault {
    #[only_role(operator, "manager")]
    fn upgrade(e: &Env, new_wasm_hash: BytesN<32>, operator: Address) {
        upgradeable::upgrade(e, &new_wasm_hash);
    }
}

// `Vec` is imported above because the `AccessControl` default methods expand to code that names it.
#[contractimpl(contracttrait)]
impl AccessControl for OzVault {}
