#![no_std]
//! Example vault, version 2 (lost field).
//!
//! BROKEN ON PURPOSE: `get` reads the key `balance` instead of `bal`, so every stored
//! balance reads as 0 after the upgrade. Airlock's drill must reject it.
//!
//! - `set` requires the `admin` signature.
//! - `upgrade` requires the `upgrader` signature. In Airlock's gated mode the
//!   upgrader is the Gate contract, so no upgrade can bypass the timelock and drill.
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, BytesN, ContractExecutable, Env,
};

#[contracttype]
pub enum Role {
    Admin,
    Upgrader,
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn __constructor(e: Env, admin: Address, upgrader: Address) {
        e.storage().instance().set(&Role::Admin, &admin);
        e.storage().instance().set(&Role::Upgrader, &upgrader);
    }

    pub fn set(e: Env, balance: i128) {
        let admin: Address = e.storage().instance().get(&Role::Admin).unwrap();
        admin.require_auth();
        e.storage().instance().set(&symbol_short!("bal"), &balance);
    }

    pub fn get(e: Env) -> i128 {
        e.storage()
            .instance()
            .get(&symbol_short!("balance"))
            .unwrap_or(0)
    }

    pub fn version(_e: Env) -> u32 {
        2
    }

    pub fn upgrade(e: Env, new_wasm_hash: BytesN<32>) {
        let upgrader: Address = e.storage().instance().get(&Role::Upgrader).unwrap();
        upgrader.require_auth();
        e.deployer()
            .update_current_contract(ContractExecutable::Wasm(new_wasm_hash));
    }
}
