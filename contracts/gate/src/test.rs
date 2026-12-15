//! Gate tests. The Simulator and the example vaults run from their built wasm files,
//! so `stellar contract build` must run before `cargo test`.
extern crate std;

use super::*;
use airlock_types::{
    fail_code, Rule, CHECK_NOT_UPGRADEABLE, CHECK_UPGRADE_REFUSED, MAX_CHECKS_PER_TARGET,
    MAX_TARGETS, PASS,
};
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke};
use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{symbol_short, vec, Event, IntoVal, Symbol, Val};

const SIMULATOR: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/airlock_simulator.wasm");
const V1: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/vault_v1.wasm");
const V2_GOOD: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/vault_v2_good.wasm");
const V2_LOST_FIELD: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/vault_v2_lost_field.wasm");
const V2_NO_UPGRADE: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/vault_v2_no_upgrade.wasm");
const OZ_VAULT: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/oz_vault.wasm");

const START: u64 = 1_000_000;
const MIN_DELAY: u64 = 60;
const BALANCE: i128 = 500;

struct World<'a> {
    e: Env,
    admin: Address,
    owner: Address,
    gate_id: Address,
    sim: Address,
    gate: GateClient<'a>,
}

fn world<'a>() -> World<'a> {
    let e = Env::default();
    e.ledger().set_timestamp(START);
    let admin = Address::generate(&e);
    let owner = Address::generate(&e);
    let sim = e.register(SIMULATOR, ());
    let gate_id = e.register(Gate, (admin.clone(), sim.clone(), MIN_DELAY));
    let gate = GateClient::new(&e, &gate_id);
    World {
        e,
        admin,
        owner,
        gate_id,
        sim,
        gate,
    }
}

impl World<'_> {
    /// Deploys a vault (own example or OpenZeppelin) and stores a balance in it.
    /// From here on every signature is checked for real: no blanket mock.
    fn vault(&self, wasm: &[u8], upgrader: &Address) -> Address {
        let e = &self.e;
        let v = e.register(wasm, (self.owner.clone(), upgrader.clone()));
        e.mock_auths(&[MockAuth {
            address: &self.owner,
            invoke: &MockAuthInvoke {
                contract: &v,
                fn_name: "set",
                args: (BALANCE,).into_val(e),
                sub_invokes: &[],
            },
        }]);
        let _: () = e.invoke_contract(&v, &symbol_short!("set"), vec![e, BALANCE.into_val(e)]);
        e.set_auths(&[]);
        v
    }

    fn gated_vault(&self) -> Address {
        self.vault(V1, &self.gate_id)
    }

    fn upload(&self, wasm: &[u8]) -> BytesN<32> {
        self.e.deployer().upload_contract_wasm(wasm)
    }

    fn sign_as(&self, who: &Address, func: &str, args: Vec<Val>) {
        self.e.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &self.gate_id,
                fn_name: func,
                args,
                sub_invokes: &[],
            },
        }]);
    }

    fn try_propose_as(
        &self,
        who: &Address,
        targets: &Vec<Address>,
        h: &BytesN<32>,
        checks: &Vec<Vec<Check>>,
        style: &CallStyle,
        delay: u64,
    ) -> Result<u64, GateError> {
        let args = (
            targets.clone(),
            h.clone(),
            checks.clone(),
            style.clone(),
            delay,
        );
        self.sign_as(who, "propose", args.into_val(&self.e));
        flatten(self.gate.try_propose(targets, h, checks, style, &delay))
    }

    fn try_propose(
        &self,
        targets: &Vec<Address>,
        h: &BytesN<32>,
        checks: &Vec<Vec<Check>>,
        delay: u64,
    ) -> Result<u64, GateError> {
        self.try_propose_as(&self.admin, targets, h, checks, &CallStyle::Plain, delay)
    }

    fn propose(&self, targets: &Vec<Address>, h: &BytesN<32>, checks: &Vec<Vec<Check>>) -> u64 {
        self.try_propose(targets, h, checks, MIN_DELAY).unwrap()
    }

    fn propose_styled(
        &self,
        targets: &Vec<Address>,
        h: &BytesN<32>,
        checks: &Vec<Vec<Check>>,
        style: &CallStyle,
    ) -> u64 {
        self.try_propose_as(&self.admin, targets, h, checks, style, MIN_DELAY)
            .unwrap()
    }

    fn wait(&self, seconds: u64) {
        let now = self.e.ledger().timestamp();
        self.e.ledger().set_timestamp(now + seconds);
    }

    fn try_launch_as(&self, who: &Address, id: u64) -> Result<u32, GateError> {
        self.sign_as(who, "launch", (id,).into_val(&self.e));
        flatten(self.gate.try_launch(&id))
    }

    fn try_launch(&self, id: u64) -> Result<u32, GateError> {
        self.try_launch_as(&self.admin, id)
    }

    /// Waits out the timelock, then launches.
    fn launch(&self, id: u64) -> u32 {
        self.wait(MIN_DELAY);
        self.try_launch(id).unwrap()
    }

    fn try_cancel_as(&self, who: &Address, id: u64) -> Result<(), GateError> {
        self.sign_as(who, "cancel", (id,).into_val(&self.e));
        flatten(self.gate.try_cancel(&id))
    }

    fn version(&self, v: &Address) -> u32 {
        self.e
            .invoke_contract(v, &Symbol::new(&self.e, "version"), Vec::new(&self.e))
    }

    fn balance(&self, v: &Address) -> i128 {
        self.e
            .invoke_contract(v, &symbol_short!("get"), Vec::new(&self.e))
    }

    fn status(&self, id: u64) -> Status {
        self.gate.get(&id).status
    }

    fn emitted<E: Event>(&self, event: &E) -> bool {
        let wanted = event.to_xdr(&self.e, &self.gate_id);
        self.e
            .events()
            .all()
            .filter_by_contract(&self.gate_id)
            .events()
            .contains(&wanted)
    }
}

type TryResult<T, C> = Result<Result<T, C>, Result<GateError, soroban_sdk::InvokeError>>;

/// Gate errors as `Err(GateError)`; any other failure (for example a missing
/// signature) panics, so tests cannot mistake one for the other.
fn flatten<T: std::fmt::Debug, C: std::fmt::Debug>(r: TryResult<T, C>) -> Result<T, GateError> {
    match r {
        Ok(Ok(v)) => Ok(v),
        Err(Ok(err)) => Err(err),
        other => panic!("not a Gate result: {other:?}"),
    }
}

fn is_host_failure<T, C>(r: &TryResult<T, C>) -> bool {
    matches!(r, Err(Err(_)))
}

fn check(e: &Env, func: &str, rule: Rule) -> Check {
    Check {
        func: Symbol::new(e, func),
        args: Vec::new(e),
        rule,
    }
}

fn same_balance(e: &Env) -> Vec<Check> {
    vec![e, check(e, "get", Rule::Same)]
}

fn one(e: &Env, v: &Address) -> Vec<Address> {
    vec![e, v.clone()]
}

// ---------------------------------------------------------------- the drill

#[test]
fn good_upgrade_passes_and_keeps_the_balance() {
    let w = world();
    let v = w.gated_vault();
    let id = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_GOOD),
        &vec![&w.e, same_balance(&w.e)],
    );
    assert_eq!(w.launch(id), PASS);
    assert!(w.emitted(&Verdict {
        id,
        passed: true,
        code: PASS,
        target: None,
        check: None,
    }));
    assert_eq!((w.version(&v), w.balance(&v)), (2, BALANCE));
    assert_eq!(w.status(id), Status::Launched);
}

#[test]
fn lost_field_upgrade_fails_and_the_vault_is_untouched() {
    let w = world();
    let v = w.gated_vault();
    let id = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_LOST_FIELD),
        &vec![&w.e, same_balance(&w.e)],
    );
    let code = w.launch(id);
    assert_eq!(code, fail_code(0, 0));
    assert!(w.emitted(&Verdict {
        id,
        passed: false,
        code,
        target: Some(0),
        check: Some(0),
    }));
    assert_eq!((w.version(&v), w.balance(&v)), (1, BALANCE));
    assert_eq!(w.status(id), Status::Failed(code));
}

/// Honesty test: the drill only sees what the checks read. With no check on the
/// balance, the data-losing version passes. The README says so.
#[test]
fn lost_field_upgrade_passes_when_no_check_reads_the_balance() {
    let w = world();
    let v = w.gated_vault();
    let id = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_LOST_FIELD),
        &vec![&w.e, Vec::new(&w.e)],
    );
    assert_eq!(w.launch(id), PASS);
    assert_eq!(w.balance(&v), 0);
}

#[test]
fn upgrade_that_removes_upgradeability_fails() {
    let w = world();
    let v = w.gated_vault();
    let id = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_NO_UPGRADE),
        &vec![&w.e, same_balance(&w.e)],
    );
    assert_eq!(w.launch(id), fail_code(0, CHECK_NOT_UPGRADEABLE));
    assert_eq!(w.version(&v), 1);
}

#[test]
fn becomes_accepts_the_announced_value() {
    let w = world();
    let v = w.gated_vault();
    let checks = vec![
        &w.e,
        check(&w.e, "get", Rule::Same),
        check(&w.e, "version", Rule::Becomes(2u32.to_xdr(&w.e))),
    ];
    let id = w.propose(&one(&w.e, &v), &w.upload(V2_GOOD), &vec![&w.e, checks]);
    assert_eq!(w.launch(id), PASS);
    assert_eq!(w.version(&v), 2);
}

#[test]
fn becomes_rejects_any_other_value() {
    let w = world();
    let v = w.gated_vault();
    let checks = vec![
        &w.e,
        check(&w.e, "get", Rule::Same),
        check(&w.e, "version", Rule::Becomes(3u32.to_xdr(&w.e))),
    ];
    let id = w.propose(&one(&w.e, &v), &w.upload(V2_GOOD), &vec![&w.e, checks]);
    assert_eq!(w.launch(id), fail_code(0, 1));
    assert_eq!(w.version(&v), 1);
}

#[test]
fn succeeds_fails_when_the_new_code_cannot_answer() {
    let w = world();
    let v = w.gated_vault();
    let checks = vec![&w.e, check(&w.e, "owner", Rule::Succeeds)];
    let id = w.propose(&one(&w.e, &v), &w.upload(V2_GOOD), &vec![&w.e, checks]);
    assert_eq!(w.launch(id), fail_code(0, 0));
    assert_eq!(w.version(&v), 1);
}

#[test]
fn succeeds_passes_when_the_new_code_answers() {
    let w = world();
    let v = w.gated_vault();
    let checks = vec![&w.e, check(&w.e, "version", Rule::Succeeds)];
    let id = w.propose(&one(&w.e, &v), &w.upload(V2_GOOD), &vec![&w.e, checks]);
    assert_eq!(w.launch(id), PASS);
}

#[test]
fn same_fails_when_the_old_code_cannot_answer() {
    let w = world();
    let v = w.gated_vault();
    let checks = vec![&w.e, check(&w.e, "owner", Rule::Same)];
    let id = w.propose(&one(&w.e, &v), &w.upload(V2_GOOD), &vec![&w.e, checks]);
    assert_eq!(w.launch(id), fail_code(0, 0));
}

#[test]
fn checks_pass_their_arguments() {
    let w = world();
    let v = w.gated_vault();
    // `version` takes no argument: a call with one argument cannot succeed.
    let mut c = check(&w.e, "version", Rule::Succeeds);
    c.args = vec![&w.e, 1u32.into_val(&w.e)];
    let id = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_GOOD),
        &vec![&w.e, vec![&w.e, c]],
    );
    assert_eq!(w.launch(id), fail_code(0, 0));
}

#[test]
fn fail_code_names_the_target_and_the_check_and_the_fleet_stays_put() {
    let w = world();
    let (a, b) = (w.gated_vault(), w.gated_vault());
    let checks = vec![
        &w.e,
        same_balance(&w.e),
        vec![
            &w.e,
            check(&w.e, "get", Rule::Same),
            check(&w.e, "version", Rule::Becomes(3u32.to_xdr(&w.e))),
        ],
    ];
    let id = w.propose(
        &vec![&w.e, a.clone(), b.clone()],
        &w.upload(V2_GOOD),
        &checks,
    );
    let code = w.launch(id);
    assert_eq!(code, fail_code(1, 1));
    assert!(w.emitted(&Verdict {
        id,
        passed: false,
        code,
        target: Some(1),
        check: Some(1),
    }));
    assert_eq!((w.version(&a), w.version(&b)), (1, 1));
}

#[test]
fn passing_fleet_upgrades_every_target() {
    let w = world();
    let targets = vec![&w.e, w.gated_vault(), w.gated_vault(), w.gated_vault()];
    let checks = vec![
        &w.e,
        same_balance(&w.e),
        same_balance(&w.e),
        same_balance(&w.e),
    ];
    let id = w.propose(&targets, &w.upload(V2_GOOD), &checks);
    assert_eq!(w.launch(id), PASS);
    for t in targets.iter() {
        assert_eq!((w.version(&t), w.balance(&t)), (2, BALANCE));
    }
}

// ------------------------------------------------------------- permissions

#[test]
fn gate_without_upgrade_permission_cannot_upgrade() {
    let w = world();
    let someone_else = Address::generate(&w.e);
    let v = w.vault(V1, &someone_else);
    let id = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_GOOD),
        &vec![&w.e, same_balance(&w.e)],
    );
    assert_eq!(w.launch(id), fail_code(0, CHECK_UPGRADE_REFUSED));
    assert_eq!(w.version(&v), 1);
}

/// Mode (a): the vault's upgrader is an account that signs the launch transaction.
/// Locally its nested signatures can only be mocked; the testnet run is the real proof.
#[test]
fn mode_a_account_upgrader_signs_the_launch() {
    let w = world();
    let ops = Address::generate(&w.e);
    let bad = w.vault(V1, &ops);
    let good = w.vault(V1, &ops);
    let fail = w.propose(
        &one(&w.e, &bad),
        &w.upload(V2_LOST_FIELD),
        &vec![&w.e, same_balance(&w.e)],
    );
    let pass = w.propose(
        &one(&w.e, &good),
        &w.upload(V2_GOOD),
        &vec![&w.e, same_balance(&w.e)],
    );
    w.wait(MIN_DELAY);
    w.e.mock_all_auths_allowing_non_root_auth();
    assert_eq!(w.gate.launch(&fail), fail_code(0, 0));
    assert_eq!(w.gate.launch(&pass), PASS);
    assert_eq!((w.version(&bad), w.version(&good)), (1, 2));
}

/// Mode (b) with an unmodified OpenZeppelin `Upgradeable` vault: the Gate holds the
/// `manager` role and is passed as the operator.
#[test]
fn openzeppelin_vault_in_gated_mode() {
    let w = world();
    let style = CallStyle::WithOperator(w.gate_id.clone());
    let checks = vec![&w.e, same_balance(&w.e)];

    let v = w.vault(OZ_VAULT, &w.gate_id);
    let lost = w.propose_styled(&one(&w.e, &v), &w.upload(V2_LOST_FIELD), &checks, &style);
    assert_eq!(w.launch(lost), fail_code(0, 0));

    // The own example's v2 keeps the balance but cannot read OpenZeppelin's roles,
    // so it could never be upgraded again.
    let foreign = w.propose_styled(&one(&w.e, &v), &w.upload(V2_GOOD), &checks, &style);
    assert_eq!(w.launch(foreign), fail_code(0, CHECK_NOT_UPGRADEABLE));
    assert_eq!(w.balance(&v), BALANCE);

    let same_code = w.propose_styled(&one(&w.e, &v), &w.upload(OZ_VAULT), &checks, &style);
    assert_eq!(w.launch(same_code), PASS);
    assert_eq!(w.balance(&v), BALANCE);
}

#[test]
fn only_the_admin_can_propose_cancel_and_launch() {
    let w = world();
    let stranger = Address::generate(&w.e);
    let v = w.gated_vault();
    let h = w.upload(V2_GOOD);
    let targets = one(&w.e, &v);
    let checks = vec![&w.e, same_balance(&w.e)];
    let style = CallStyle::Plain;

    let args = (
        targets.clone(),
        h.clone(),
        checks.clone(),
        style.clone(),
        MIN_DELAY,
    );
    w.sign_as(&stranger, "propose", args.into_val(&w.e));
    assert!(is_host_failure(
        &w.gate
            .try_propose(&targets, &h, &checks, &style, &MIN_DELAY)
    ));

    let id = w.propose(&targets, &h, &checks);
    w.sign_as(&stranger, "cancel", (id,).into_val(&w.e));
    assert!(is_host_failure(&w.gate.try_cancel(&id)));

    w.wait(MIN_DELAY);
    w.sign_as(&stranger, "launch", (id,).into_val(&w.e));
    assert!(is_host_failure(&w.gate.try_launch(&id)));
    assert_eq!(w.status(id), Status::Pending);
    assert_eq!(w.version(&v), 1);
}

// --------------------------------------------------------------- timelock

#[test]
fn proposal_is_stored_with_its_eta_and_announced() {
    let w = world();
    let v = w.gated_vault();
    let h = w.upload(V2_GOOD);
    let checks = vec![&w.e, same_balance(&w.e)];
    let id = w.try_propose(&one(&w.e, &v), &h, &checks, 3_600).unwrap();
    assert!(w.emitted(&Proposed {
        id,
        targets: one(&w.e, &v),
        new_wasm_hash: h.clone(),
        call_style: CallStyle::Plain,
        check_count: 1,
        checks_sha256: w.e.crypto().sha256(&checks.clone().to_xdr(&w.e)).to_bytes(),
        eta: START + 3_600,
    }));
    let p = w.gate.get(&id);
    assert_eq!(p.eta, START + 3_600);
    assert_eq!(p.status, Status::Pending);
    assert_eq!(p.new_wasm_hash, h);
}

#[test]
fn proposal_ids_count_up() {
    let w = world();
    let v = w.gated_vault();
    let h = w.upload(V2_GOOD);
    let checks = vec![&w.e, same_balance(&w.e)];
    let first = w.propose(&one(&w.e, &v), &h, &checks);
    let second = w.propose(&one(&w.e, &v), &h, &checks);
    assert_eq!(second, first + 1);
}

#[test]
fn launch_waits_for_the_eta() {
    let w = world();
    let v = w.gated_vault();
    let id = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_GOOD),
        &vec![&w.e, same_balance(&w.e)],
    );
    w.wait(MIN_DELAY - 1);
    assert_eq!(w.try_launch(id), Err(GateError::TooEarly));
    assert_eq!(w.version(&v), 1);
    w.wait(1);
    assert_eq!(w.try_launch(id), Ok(PASS));
}

#[test]
fn cancelled_proposal_cannot_launch() {
    let w = world();
    let v = w.gated_vault();
    let id = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_GOOD),
        &vec![&w.e, same_balance(&w.e)],
    );
    assert_eq!(w.try_cancel_as(&w.admin, id), Ok(()));
    assert!(w.emitted(&Cancelled { id }));
    assert_eq!(w.status(id), Status::Cancelled);
    w.wait(MIN_DELAY);
    assert_eq!(w.try_launch(id), Err(GateError::NotPending));
    assert_eq!(w.try_cancel_as(&w.admin, id), Err(GateError::NotPending));
    assert_eq!(w.version(&v), 1);
}

#[test]
fn a_decided_proposal_cannot_run_again() {
    let w = world();
    let v = w.gated_vault();
    let ok = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_GOOD),
        &vec![&w.e, same_balance(&w.e)],
    );
    assert_eq!(w.launch(ok), PASS);
    assert_eq!(w.try_launch(ok), Err(GateError::NotPending));
    assert_eq!(w.try_cancel_as(&w.admin, ok), Err(GateError::NotPending));

    let bad = w.propose(
        &one(&w.e, &v),
        &w.upload(V2_LOST_FIELD),
        &vec![&w.e, same_balance(&w.e)],
    );
    assert!(w.launch(bad) > PASS);
    assert_eq!(w.try_launch(bad), Err(GateError::NotPending));
}

#[test]
fn unknown_proposal_is_reported() {
    let w = world();
    assert_eq!(
        flatten(w.gate.try_get(&7)).err(),
        Some(GateError::UnknownProposal)
    );
    assert_eq!(w.try_launch(7), Err(GateError::UnknownProposal));
    assert_eq!(
        w.try_cancel_as(&w.admin, 7),
        Err(GateError::UnknownProposal)
    );
}

#[test]
fn config_is_readable() {
    let w = world();
    assert_eq!(
        w.gate.config(),
        Config {
            admin: w.admin.clone(),
            simulator: w.sim.clone(),
            min_delay: MIN_DELAY,
        }
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn constructor_rejects_a_minimum_delay_above_the_maximum() {
    let e = Env::default();
    let admin = Address::generate(&e);
    let sim = e.register(SIMULATOR, ());
    e.register(Gate, (admin, sim, MAX_DELAY + 1));
}

// ----------------------------------------------------------- input limits

#[test]
fn delay_must_be_within_bounds() {
    let w = world();
    let v = w.gated_vault();
    let (t, h, c) = (
        one(&w.e, &v),
        w.upload(V2_GOOD),
        vec![&w.e, same_balance(&w.e)],
    );
    assert_eq!(
        w.try_propose(&t, &h, &c, MIN_DELAY - 1),
        Err(GateError::DelayTooShort)
    );
    assert_eq!(
        w.try_propose(&t, &h, &c, MAX_DELAY + 1),
        Err(GateError::DelayTooLong)
    );
    assert!(w.try_propose(&t, &h, &c, MAX_DELAY).is_ok());
}

#[test]
fn targets_must_be_present_unique_and_not_airlock_itself() {
    let w = world();
    let v = w.gated_vault();
    let h = w.upload(V2_GOOD);
    let e = &w.e;
    assert_eq!(
        w.try_propose(&Vec::new(e), &h, &Vec::new(e), MIN_DELAY),
        Err(GateError::NoTargets)
    );
    let twice = vec![e, v.clone(), v.clone()];
    let two_checks = vec![e, same_balance(e), same_balance(e)];
    assert_eq!(
        w.try_propose(&twice, &h, &two_checks, MIN_DELAY),
        Err(GateError::DuplicateTarget)
    );
    let c = vec![e, same_balance(e)];
    assert_eq!(
        w.try_propose(&one(e, &w.gate_id), &h, &c, MIN_DELAY),
        Err(GateError::InvalidTarget)
    );
    assert_eq!(
        w.try_propose(&one(e, &w.sim), &h, &c, MIN_DELAY),
        Err(GateError::InvalidTarget)
    );
}

#[test]
fn each_target_needs_its_own_check_list() {
    let w = world();
    let v = w.gated_vault();
    let h = w.upload(V2_GOOD);
    let checks = vec![&w.e, same_balance(&w.e), same_balance(&w.e)];
    assert_eq!(
        w.try_propose(&one(&w.e, &v), &h, &checks, MIN_DELAY),
        Err(GateError::ChecksMismatch)
    );
}

#[test]
fn too_many_targets_or_checks_are_rejected() {
    let w = world();
    let e = &w.e;
    let h = w.upload(V2_GOOD);

    let mut targets = Vec::new(e);
    let mut checks = Vec::new(e);
    for _ in 0..=MAX_TARGETS {
        targets.push_back(Address::generate(e));
        checks.push_back(Vec::new(e));
    }
    assert_eq!(
        w.try_propose(&targets, &h, &checks, MIN_DELAY),
        Err(GateError::TooManyTargets)
    );

    let mut many = Vec::new(e);
    for _ in 0..=MAX_CHECKS_PER_TARGET {
        many.push_back(check(e, "get", Rule::Same));
    }
    let v = Address::generate(e);
    assert_eq!(
        w.try_propose(&one(e, &v), &h, &vec![e, many], MIN_DELAY),
        Err(GateError::TooManyChecks)
    );
}

#[test]
fn a_drill_too_heavy_for_one_transaction_is_rejected() {
    let w = world();
    let e = &w.e;
    let h = w.upload(V2_GOOD);
    let mut full = Vec::new(e);
    for _ in 0..MAX_CHECKS_PER_TARGET {
        full.push_back(check(e, "get", Rule::Same));
    }
    let mut targets = Vec::new(e);
    let mut checks = Vec::new(e);
    for _ in 0..MAX_TARGETS {
        targets.push_back(Address::generate(e));
        checks.push_back(full.clone());
    }
    assert_eq!(
        w.try_propose(&targets, &h, &checks, MIN_DELAY),
        Err(GateError::DrillTooHeavy)
    );
}

// ------------------------------------------------------------------ fleet

impl World<'_> {
    fn gated_vault_holding(&self, balance: i128) -> Address {
        let v = self.gated_vault();
        self.e.mock_auths(&[MockAuth {
            address: &self.owner,
            invoke: &MockAuthInvoke {
                contract: &v,
                fn_name: "set",
                args: (balance,).into_val(&self.e),
                sub_invokes: &[],
            },
        }]);
        let _: () = self.e.invoke_contract(
            &v,
            &symbol_short!("set"),
            vec![&self.e, balance.into_val(&self.e)],
        );
        self.e.set_auths(&[]);
        v
    }
}

/// The biggest fleet the Gate accepts, with one vault whose upgrade rights were
/// never handed to the Gate, in last place: nothing is upgraded.
#[test]
fn full_fleet_with_one_unready_vault_upgrades_nothing() {
    let w = world();
    let mut targets = Vec::new(&w.e);
    let mut checks = Vec::new(&w.e);
    for _ in 0..MAX_TARGETS - 1 {
        targets.push_back(w.gated_vault());
        checks.push_back(same_balance(&w.e));
    }
    let forgotten = w.vault(V1, &Address::generate(&w.e));
    targets.push_back(forgotten);
    checks.push_back(same_balance(&w.e));
    w.e.cost_estimate().budget().reset_unlimited();

    let id = w.propose(&targets, &w.upload(V2_GOOD), &checks);
    let code = w.launch(id);
    assert_eq!(code, fail_code(MAX_TARGETS - 1, CHECK_UPGRADE_REFUSED));
    for t in targets.iter() {
        assert_eq!((w.version(&t), w.balance(&t)), (1, BALANCE));
    }
}

/// The same fleet without the unready vault: every vault is upgraded.
#[test]
fn full_ready_fleet_upgrades_every_vault() {
    let w = world();
    let mut targets = Vec::new(&w.e);
    let mut checks = Vec::new(&w.e);
    for _ in 0..MAX_TARGETS {
        targets.push_back(w.gated_vault());
        checks.push_back(same_balance(&w.e));
    }
    w.e.cost_estimate().budget().reset_unlimited();

    let id = w.propose(&targets, &w.upload(V2_GOOD), &checks);
    assert_eq!(w.launch(id), PASS);
    for t in targets.iter() {
        assert_eq!((w.version(&t), w.balance(&t)), (2, BALANCE));
    }
}

/// Each target has its own check list: here every vault must keep its own
/// balance (`Becomes` with that vault's value). One wrong expectation in the
/// middle stops the whole fleet and the code names that vault.
#[test]
fn per_target_expectations_stop_the_fleet_at_the_wrong_one() {
    let w = world();
    let mut targets = Vec::new(&w.e);
    let mut checks = Vec::new(&w.e);
    for i in 0..5i128 {
        let balance = 100 + i;
        targets.push_back(w.gated_vault_holding(balance));
        let expected = if i == 2 { balance + 1 } else { balance };
        checks.push_back(vec![
            &w.e,
            check(&w.e, "get", Rule::Becomes(expected.to_xdr(&w.e))),
        ]);
    }
    let id = w.propose(&targets, &w.upload(V2_GOOD), &checks);
    assert_eq!(w.launch(id), fail_code(2, 0));
    for (i, t) in targets.iter().enumerate() {
        assert_eq!((w.version(&t), w.balance(&t)), (1, 100 + i as i128));
    }
}

/// The heaviest proposals the limits allow are accepted.
#[test]
fn heaviest_allowed_shapes_are_accepted() {
    let w = world();
    let e = &w.e;
    let h = w.upload(V2_GOOD);
    for (n, k) in [(MAX_TARGETS, 3), (23, MAX_CHECKS_PER_TARGET)] {
        let mut list = Vec::new(e);
        for _ in 0..k {
            list.push_back(check(e, "get", Rule::Same));
        }
        let mut targets = Vec::new(e);
        let mut checks = Vec::new(e);
        for _ in 0..n {
            targets.push_back(Address::generate(e));
            checks.push_back(list.clone());
        }
        assert!(
            w.try_propose(&targets, &h, &checks, MIN_DELAY).is_ok(),
            "{n} x {k}"
        );
    }
}

/// Resource use of a full launch (drill + real upgrades) for fleet shapes, on
/// the same host the network runs. Run with
/// `cargo test -p airlock-gate measure_launch -- --ignored --nocapture`.
/// Testnet limits per transaction: 400,000,000 instructions, 41,943,040 bytes of memory.
#[test]
#[ignore]
fn measure_launch_resources() {
    std::println!("targets x checks | instructions | memory bytes | % cpu | % mem");
    for (n, k) in [(1u32, 1u32), (10, 3), (30, 1), (30, 3), (23, 5)] {
        let w = world();
        w.e.cost_estimate().budget().reset_unlimited();
        let mut list = Vec::new(&w.e);
        for _ in 0..k {
            list.push_back(check(&w.e, "get", Rule::Same));
        }
        let mut targets = Vec::new(&w.e);
        let mut checks = Vec::new(&w.e);
        for _ in 0..n {
            targets.push_back(w.gated_vault());
            checks.push_back(list.clone());
        }
        let id = w.propose(&targets, &w.upload(V2_GOOD), &checks);
        w.wait(MIN_DELAY);
        w.sign_as(&w.admin, "launch", (id,).into_val(&w.e));
        assert_eq!(w.gate.launch(&id), PASS);
        let r = w.e.cost_estimate().resources();
        std::println!(
            "{n} x {k} | {} | {} | {:.0} | {:.0}",
            r.instructions,
            r.mem_bytes,
            r.instructions as f64 / 4e8 * 100.0,
            r.mem_bytes as f64 / 41_943_040.0 * 100.0
        );
    }
}
