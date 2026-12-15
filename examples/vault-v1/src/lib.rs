#![no_std]
//! Example vault, version 1.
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
            .get(&symbol_short!("bal"))
            .unwrap_or(0)
    }

    pub fn version(_e: Env) -> u32 {
        1
    }

    pub fn upgrade(e: Env, new_wasm_hash: BytesN<32>) {
        let upgrader: Address = e.storage().instance().get(&Role::Upgrader).unwrap();
        upgrader.require_auth();
        e.deployer()
            .update_current_contract(ContractExecutable::Wasm(new_wasm_hash));
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
    use soroban_sdk::IntoVal;

    // Built by `stellar contract build` before `cargo test` (see AGENTS.md).
    const V2_GOOD: &[u8] =
        include_bytes!("../../../target/wasm32v1-none/release/vault_v2_good.wasm");

    fn setup(e: &Env) -> (Address, Address, VaultClient<'_>) {
        let admin = Address::generate(e);
        let upgrader = Address::generate(e);
        let id = e.register(Vault, (admin.clone(), upgrader.clone()));
        (admin, upgrader, VaultClient::new(e, &id))
    }

    /// Calls `upgrade` with only `signer`'s signature.
    fn upgrade_signed_by(e: &Env, v: &VaultClient, signer: &Address, hash: &BytesN<32>) -> bool {
        e.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &v.address,
                fn_name: "upgrade",
                args: (hash.clone(),).into_val(e),
                sub_invokes: &[],
            },
        }]);
        v.try_upgrade(hash).is_ok()
    }

    #[test]
    fn admin_can_set_balance() {
        let e = Env::default();
        let (admin, _, v) = setup(&e);
        e.mock_all_auths();
        v.set(&500);
        assert_eq!(e.auths()[0].0, admin);
        assert_eq!(v.get(), 500);
    }

    #[test]
    fn set_without_admin_signature_fails() {
        let e = Env::default();
        let (_, _, v) = setup(&e);
        assert!(v.try_set(&500).is_err());
    }

    #[test]
    fn only_the_upgrader_can_upgrade() {
        let e = Env::default();
        let (admin, upgrader, v) = setup(&e);
        let hash = e.deployer().upload_contract_wasm(V2_GOOD);
        assert!(!upgrade_signed_by(&e, &v, &admin, &hash));
        assert_eq!(v.version(), 1);
        assert!(upgrade_signed_by(&e, &v, &upgrader, &hash));
        assert_eq!(v.version(), 2);
    }
}
