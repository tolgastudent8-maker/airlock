extern crate std;

use super::*;
use airlock_types::{fail_code, Rule, CHECK_NOT_UPGRADEABLE, PASS};
use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{symbol_short, vec, IntoVal, Symbol};

const V1: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/vault_v1.wasm");
const V2_GOOD: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/vault_v2_good.wasm");
const V2_NO_UPGRADE: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/vault_v2_no_upgrade.wasm");

/// A vault whose upgrader is the test's direct caller-less world: every auth is mocked,
/// because this file tests the Simulator alone. Auth through the Gate is tested in the Gate crate.
fn setup(e: &Env) -> (SimulatorClient<'_>, Address) {
    let admin = Address::generate(e);
    let vault = e.register(V1, (admin.clone(), admin.clone()));
    e.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &vault,
            fn_name: "set",
            args: (500i128,).into_val(e),
            sub_invokes: &[],
        },
    }]);
    let _: () = e.invoke_contract(&vault, &symbol_short!("set"), vec![e, 500i128.into_val(e)]);
    e.mock_all_auths_allowing_non_root_auth();
    (SimulatorClient::new(e, &e.register(Simulator, ())), vault)
}

fn version(e: &Env, vault: &Address) -> u32 {
    e.invoke_contract(vault, &Symbol::new(e, "version"), Vec::new(e))
}

fn same_get(e: &Env) -> Check {
    Check {
        func: symbol_short!("get"),
        args: Vec::new(e),
        rule: Rule::Same,
    }
}

fn code(
    r: Result<Result<(), soroban_sdk::ConversionError>, Result<Error, soroban_sdk::InvokeError>>,
) -> u32 {
    match r {
        Err(Ok(err)) => err.get_code(),
        other => panic!("drill must end with a contract error, got {other:?}"),
    }
}

#[test]
fn passing_drill_still_ends_in_an_error_and_leaves_no_trace() {
    let e = Env::default();
    let (sim, vault) = setup(&e);
    let h = e.deployer().upload_contract_wasm(V2_GOOD);
    let r = sim.try_drill(
        &vec![&e, vault.clone()],
        &h,
        &vec![&e, vec![&e, same_get(&e)]],
        &CallStyle::Plain,
    );
    assert_eq!(code(r), PASS);
    assert_eq!(version(&e, &vault), 1, "the drill must be rolled back");
}

#[test]
fn new_code_that_cannot_upgrade_fails_on_the_upgradeability_slot() {
    let e = Env::default();
    let (sim, vault) = setup(&e);
    let h = e.deployer().upload_contract_wasm(V2_NO_UPGRADE);
    let r = sim.try_drill(
        &vec![&e, vault.clone()],
        &h,
        &vec![&e, Vec::new(&e)],
        &CallStyle::Plain,
    );
    assert_eq!(code(r), fail_code(0, CHECK_NOT_UPGRADEABLE));
    assert_eq!(version(&e, &vault), 1);
}
