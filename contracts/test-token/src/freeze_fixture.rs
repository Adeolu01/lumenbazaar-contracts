//! Deterministic frozen-account fixture for synthetic test assets.
//!
//! This module is compiled only behind the opt-in `testutils` feature and is
//! never part of the default `test-token` WASM build, the contract interface,
//! or the frozen specs. It models an issuer that can freeze individual
//! accounts so tests can check how callers behave when a Stellar-style asset
//! refuses to move funds, without adding freeze semantics to
//! [`crate::TestTokenContract`] or to any production contract assumption.
//!
//! Invariants enforced here and covered by `freeze_fixture_test.rs`:
//!
//! - A frozen account can neither send nor receive, and cannot be minted to.
//! - Freezing never changes a balance or the total supply.
//! - `freeze` and `unfreeze` are strict state transitions: repeating one is
//!   rejected instead of silently succeeding, so tests can assert exactly one
//!   state change and exactly one event per transition.
//! - A rejected call leaves balances, supply, freeze flags and events
//!   unchanged.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Env, String,
};

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Balance(Address),
    TotalSupply,
    Frozen(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum FrozenTokenError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    InsufficientBalance = 4,
    BalanceOverflow = 5,
    AccountFrozen = 6,
    AlreadyFrozen = 7,
    NotFrozen = 8,
}

/// Emitted once when an account transitions from active to frozen.
#[contractevent]
pub struct AccountFrozen {
    #[topic]
    pub account: Address,
}

/// Emitted once when an account transitions from frozen to active.
#[contractevent]
pub struct AccountUnfrozen {
    #[topic]
    pub account: Address,
}

#[contract]
pub struct FrozenAccountTokenContract;

#[contractimpl]
impl FrozenAccountTokenContract {
    pub fn initialize(env: Env, admin: Address) -> Result<(), FrozenTokenError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(FrozenTokenError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::TotalSupply, &0_i128);
        Ok(())
    }

    pub fn mint(env: Env, to: Address, amount: i128) -> Result<(), FrozenTokenError> {
        let admin = read_admin(&env)?;
        validate_positive_amount(amount)?;
        admin.require_auth();
        ensure_not_frozen(&env, &to)?;

        let supply = read_total_supply(&env)
            .checked_add(amount)
            .ok_or(FrozenTokenError::BalanceOverflow)?;
        credit(&env, &to, amount)?;
        env.storage().instance().set(&DataKey::TotalSupply, &supply);
        Ok(())
    }

    /// Freezes `account`. Rejects an account that is already frozen.
    pub fn freeze(env: Env, account: Address) -> Result<(), FrozenTokenError> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        if is_frozen(&env, &account) {
            return Err(FrozenTokenError::AlreadyFrozen);
        }
        env.storage()
            .persistent()
            .set(&DataKey::Frozen(account.clone()), &true);
        AccountFrozen { account }.publish(&env);
        Ok(())
    }

    /// Unfreezes `account`. Rejects an account that is not frozen.
    pub fn unfreeze(env: Env, account: Address) -> Result<(), FrozenTokenError> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        if !is_frozen(&env, &account) {
            return Err(FrozenTokenError::NotFrozen);
        }
        env.storage()
            .persistent()
            .remove(&DataKey::Frozen(account.clone()));
        AccountUnfrozen { account }.publish(&env);
        Ok(())
    }

    pub fn is_frozen(env: Env, account: Address) -> bool {
        is_frozen(&env, &account)
    }

    pub fn transfer(
        env: Env,
        from: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), FrozenTokenError> {
        validate_positive_amount(amount)?;
        from.require_auth();
        ensure_not_frozen(&env, &from)?;
        ensure_not_frozen(&env, &to)?;
        debit(&env, &from, amount)?;
        credit(&env, &to, amount)
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        read_balance(&env, &id)
    }

    pub fn total_supply(env: Env) -> i128 {
        read_total_supply(&env)
    }

    pub fn decimals() -> u32 {
        7
    }

    pub fn name(env: Env) -> String {
        String::from_str(&env, "LumenBazaar Frozen Fixture Token")
    }

    pub fn symbol(env: Env) -> String {
        String::from_str(&env, "LFZ")
    }

    pub fn utility_only(_env: Env) -> bool {
        true
    }
}

fn read_admin(env: &Env) -> Result<Address, FrozenTokenError> {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(FrozenTokenError::NotInitialized)
}

fn read_total_supply(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::TotalSupply)
        .unwrap_or(0)
}

fn is_frozen(env: &Env, account: &Address) -> bool {
    env.storage()
        .persistent()
        .get(&DataKey::Frozen(account.clone()))
        .unwrap_or(false)
}

fn ensure_not_frozen(env: &Env, account: &Address) -> Result<(), FrozenTokenError> {
    if is_frozen(env, account) {
        return Err(FrozenTokenError::AccountFrozen);
    }
    Ok(())
}

fn read_balance(env: &Env, account: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::Balance(account.clone()))
        .unwrap_or(0)
}

fn write_balance(env: &Env, account: &Address, amount: i128) {
    env.storage()
        .persistent()
        .set(&DataKey::Balance(account.clone()), &amount);
}

fn validate_positive_amount(amount: i128) -> Result<(), FrozenTokenError> {
    if amount <= 0 {
        return Err(FrozenTokenError::InvalidAmount);
    }
    Ok(())
}

fn credit(env: &Env, account: &Address, amount: i128) -> Result<(), FrozenTokenError> {
    let updated = read_balance(env, account)
        .checked_add(amount)
        .ok_or(FrozenTokenError::BalanceOverflow)?;
    write_balance(env, account, updated);
    Ok(())
}

fn debit(env: &Env, account: &Address, amount: i128) -> Result<(), FrozenTokenError> {
    let balance = read_balance(env, account);
    if balance < amount {
        return Err(FrozenTokenError::InsufficientBalance);
    }
    write_balance(env, account, balance - amount);
    Ok(())
}
