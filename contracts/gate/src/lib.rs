#![no_std]
//! Airlock Gate: timelocked contract upgrades that must pass a drill first.
//!
//! 1. `propose` announces the targets, the new wasm hash and the checks, and
//!    starts the timelock. Checks and expected values are locked here: nobody
//!    can change them before the launch.
//! 2. `cancel` drops a pending proposal.
//! 3. `launch`, after the timelock, asks the Simulator to rehearse the upgrade
//!    on the targets' real data. The rehearsal is always rolled back. On PASS
//!    the Gate upgrades every target in the same transaction. On FAIL nothing
//!    changes, the transaction still succeeds and the verdict stays on-chain,
//!    as an event and in the proposal's stored status.
//!
//! All three are admin-only. The Gate cannot be upgraded itself: it has no
//! `upgrade` function, on purpose.
//!
//! **Permission.** A target is upgraded either by the Gate (gated mode: the
//! target's upgrader is the Gate, so no upgrade can skip the timelock and the
//! drill) or by an account that signs the launch transaction. In gated mode the
//! Gate pre-authorizes the two `upgrade` calls the drill makes on each target,
//! because inside the drill the Gate is not the direct caller.
use airlock_types::{
    decode_fail, drill_cost, upgrade_args, CallStyle, Check, DRILL_ABORTED, MAX_CHECKS_PER_TARGET,
    MAX_DRILL_COST, MAX_TARGETS, PASS,
};
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::xdr::{ScErrorType, ToXdr};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, vec,
    Address, BytesN, Env, Error, IntoVal, Symbol, Vec,
};

/// Longest timelock, in seconds (90 days).
pub const MAX_DELAY: u64 = 90 * 24 * 60 * 60;

const DAY_IN_LEDGERS: u32 = 17_280;
/// Stored proposals are kept alive for at least this long after each write.
const TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const TTL_EXTEND_TO: u32 = 120 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GateError {
    MinDelayTooLong = 1,
    DelayTooShort = 2,
    DelayTooLong = 3,
    NoTargets = 4,
    TooManyTargets = 5,
    DuplicateTarget = 6,
    /// The Gate and its Simulator cannot be targets (a contract cannot call itself).
    InvalidTarget = 7,
    /// `checks` must hold one list per target.
    ChecksMismatch = 8,
    TooManyChecks = 9,
    DrillTooHeavy = 10,
    UnknownProposal = 11,
    NotPending = 12,
    TooEarly = 13,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Pending,
    Cancelled,
    Launched,
    /// The drill failed with this code; no target changed.
    Failed(u32),
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Proposal {
    pub targets: Vec<Address>,
    pub new_wasm_hash: BytesN<32>,
    pub checks: Vec<Vec<Check>>,
    pub call_style: CallStyle,
    /// Earliest launch time (ledger timestamp, seconds).
    pub eta: u64,
    pub status: Status,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub simulator: Address,
    pub min_delay: u64,
}

#[contracttype]
enum Key {
    Config,
    NextId,
    Proposal(u64),
}

/// A proposal was announced. `checks_sha256` is the SHA-256 of the XDR of the
/// full check list, which `get` returns.
#[contractevent]
#[derive(Clone, Debug)]
pub struct Proposed {
    #[topic]
    pub id: u64,
    pub targets: Vec<Address>,
    pub new_wasm_hash: BytesN<32>,
    pub call_style: CallStyle,
    pub check_count: u32,
    pub checks_sha256: BytesN<32>,
    pub eta: u64,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Cancelled {
    #[topic]
    pub id: u64,
}

/// Result of a launch. On FAIL, `target` and `check` are positions in the
/// proposal (check 98: upgrade refused, 99: no longer upgradeable).
#[contractevent]
#[derive(Clone, Debug)]
pub struct Verdict {
    #[topic]
    pub id: u64,
    pub passed: bool,
    pub code: u32,
    pub target: Option<u32>,
    pub check: Option<u32>,
}

#[contract]
pub struct Gate;

#[contractimpl]
impl Gate {
    pub fn __constructor(e: Env, admin: Address, simulator: Address, min_delay: u64) {
        if min_delay > MAX_DELAY {
            panic_with_error!(&e, GateError::MinDelayTooLong);
        }
        let config = Config {
            admin,
            simulator,
            min_delay,
        };
        e.storage().instance().set(&Key::Config, &config);
        e.storage().instance().set(&Key::NextId, &1u64);
    }

    pub fn config(e: Env) -> Config {
        load_config(&e)
    }

    /// Announces an upgrade and starts its timelock. Returns the proposal id.
    pub fn propose(
        e: Env,
        targets: Vec<Address>,
        new_wasm_hash: BytesN<32>,
        checks: Vec<Vec<Check>>,
        call_style: CallStyle,
        delay: u64,
    ) -> Result<u64, GateError> {
        let config = load_config(&e);
        config.admin.require_auth();

        if delay < config.min_delay {
            return Err(GateError::DelayTooShort);
        }
        if delay > MAX_DELAY {
            return Err(GateError::DelayTooLong);
        }
        validate_targets(&e, &config, &targets)?;
        validate_checks(&targets, &checks)?;
        let eta = e
            .ledger()
            .timestamp()
            .checked_add(delay)
            .ok_or(GateError::DelayTooLong)?;

        let id: u64 = e.storage().instance().get(&Key::NextId).unwrap_or(1);
        e.storage().instance().set(&Key::NextId, &(id + 1));
        let proposal = Proposal {
            targets: targets.clone(),
            new_wasm_hash: new_wasm_hash.clone(),
            checks: checks.clone(),
            call_style: call_style.clone(),
            eta,
            status: Status::Pending,
        };
        save(&e, id, &proposal);

        let check_count = checks.iter().map(|list| list.len()).sum();
        Proposed {
            id,
            targets,
            new_wasm_hash,
            call_style,
            check_count,
            checks_sha256: e.crypto().sha256(&checks.to_xdr(&e)).to_bytes(),
            eta,
        }
        .publish(&e);
        Ok(id)
    }

    /// Drops a pending proposal.
    pub fn cancel(e: Env, id: u64) -> Result<(), GateError> {
        load_config(&e).admin.require_auth();
        let mut proposal = load(&e, id)?;
        if proposal.status != Status::Pending {
            return Err(GateError::NotPending);
        }
        proposal.status = Status::Cancelled;
        save(&e, id, &proposal);
        Cancelled { id }.publish(&e);
        Ok(())
    }

    /// Runs the drill and, if it passes, the upgrade. Returns the verdict code
    /// (1 = PASS). A FAIL is a normal return: the transaction succeeds so that
    /// the verdict stays on-chain.
    pub fn launch(e: Env, id: u64) -> Result<u32, GateError> {
        let config = load_config(&e);
        config.admin.require_auth();
        let mut proposal = load(&e, id)?;
        if proposal.status != Status::Pending {
            return Err(GateError::NotPending);
        }
        if e.ledger().timestamp() < proposal.eta {
            return Err(GateError::TooEarly);
        }

        let args = upgrade_args(&e, &proposal.new_wasm_hash, &proposal.call_style);
        if gate_may_be_upgrader(&e, &proposal.call_style) {
            authorize_drill_upgrades(&e, &proposal.targets, &args);
        }
        let code = drill(&e, &config.simulator, &proposal);

        if code == PASS {
            let upgrade = Symbol::new(&e, "upgrade");
            for target in proposal.targets.iter() {
                let _: () = e.invoke_contract(&target, &upgrade, args.clone());
            }
            proposal.status = Status::Launched;
        } else {
            proposal.status = Status::Failed(code);
        }
        save(&e, id, &proposal);

        let position = decode_fail(code);
        Verdict {
            id,
            passed: code == PASS,
            code,
            target: position.map(|(t, _)| t),
            check: position.map(|(_, c)| c),
        }
        .publish(&e);
        Ok(code)
    }

    pub fn get(e: Env, id: u64) -> Result<Proposal, GateError> {
        load(&e, id)
    }
}

fn load_config(e: &Env) -> Config {
    e.storage().instance().get(&Key::Config).unwrap()
}

fn load(e: &Env, id: u64) -> Result<Proposal, GateError> {
    e.storage()
        .persistent()
        .get(&Key::Proposal(id))
        .ok_or(GateError::UnknownProposal)
}

fn save(e: &Env, id: u64, proposal: &Proposal) {
    let key = Key::Proposal(id);
    e.storage().persistent().set(&key, proposal);
    e.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    e.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn validate_targets(e: &Env, config: &Config, targets: &Vec<Address>) -> Result<(), GateError> {
    if targets.is_empty() {
        return Err(GateError::NoTargets);
    }
    if targets.len() > MAX_TARGETS {
        return Err(GateError::TooManyTargets);
    }
    let gate = e.current_contract_address();
    for (i, target) in targets.iter().enumerate() {
        if target == gate || target == config.simulator {
            return Err(GateError::InvalidTarget);
        }
        if targets.iter().skip(i + 1).any(|other| other == target) {
            return Err(GateError::DuplicateTarget);
        }
    }
    Ok(())
}

fn validate_checks(targets: &Vec<Address>, checks: &Vec<Vec<Check>>) -> Result<(), GateError> {
    if checks.len() != targets.len() {
        return Err(GateError::ChecksMismatch);
    }
    if checks.iter().any(|list| list.len() > MAX_CHECKS_PER_TARGET) {
        return Err(GateError::TooManyChecks);
    }
    if drill_cost(checks) > MAX_DRILL_COST {
        return Err(GateError::DrillTooHeavy);
    }
    Ok(())
}

/// With `Plain`, the upgrader is not visible from outside, so the Gate always
/// offers its authorization; it is used only where the Gate is the upgrader.
fn gate_may_be_upgrader(e: &Env, style: &CallStyle) -> bool {
    match style {
        CallStyle::Plain => true,
        CallStyle::WithOperator(operator) => *operator == e.current_contract_address(),
    }
}

/// Authorizes, for this invocation only, the two `upgrade` calls the drill makes
/// on each target (upgrade, then "can it still upgrade?"), with exactly these
/// arguments.
fn authorize_drill_upgrades(e: &Env, targets: &Vec<Address>, args: &Vec<soroban_sdk::Val>) {
    let upgrade = Symbol::new(e, "upgrade");
    let mut entries = Vec::new(e);
    for target in targets.iter() {
        let entry = InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: target,
                fn_name: upgrade.clone(),
                args: args.clone(),
            },
            sub_invocations: Vec::new(e),
        });
        entries.push_back(entry.clone());
        entries.push_back(entry);
    }
    e.authorize_as_current_contract(entries);
}

/// Calls the Simulator and reads the verdict from its error code.
fn drill(e: &Env, simulator: &Address, proposal: &Proposal) -> u32 {
    let result = e.try_invoke_contract::<(), Error>(
        simulator,
        &Symbol::new(e, "drill"),
        vec![
            e,
            proposal.targets.into_val(e),
            proposal.new_wasm_hash.into_val(e),
            proposal.checks.into_val(e),
            proposal.call_style.into_val(e),
        ],
    );
    match result {
        Err(Ok(err)) if err.is_type(ScErrorType::Contract) && err.get_code() != 0 => err.get_code(),
        _ => DRILL_ABORTED,
    }
}

#[cfg(test)]
mod test;
