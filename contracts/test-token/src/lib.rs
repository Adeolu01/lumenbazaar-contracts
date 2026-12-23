#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]
#![no_std]

#[cfg(feature = "testutils")]
pub mod adversarial;
#[cfg(feature = "testutils")]
pub mod asset_probe;
#[cfg(feature = "testutils")]
pub mod conformance;
#[cfg(feature = "testutils")]
pub mod decimal_matrix;
#[cfg(feature = "testutils")]
pub mod freeze_fixture;
#[cfg(feature = "testutils")]
pub mod reentry;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, String,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Balance(Address),
    MintCeiling,
    TotalSupply,
    /// Allowance granted by `owner` (first address) to `spender` (second).
    Allowance(Address, Address),
    /// Present (and `true`) only while the account's authorization is revoked.
    Revoked(Address),
}

/// Test-only spending allowance. `expiration_ledger` is the last ledger
/// (inclusive) at which the allowance can be spent.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowanceValue {
    pub amount: i128,
    pub expiration_ledger: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum TokenError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    InsufficientBalance = 4,
    BalanceOverflow = 5,
    MintCeilingExceeded = 6,
    /// The sender or recipient has had its test authorization revoked.
    AccountNotAuthorized = 7,
    InsufficientAllowance = 8,
    AllowanceExpired = 9,
    InvalidExpiration = 10,
}

/// Emitted once when an account's test authorization is revoked.
#[contractevent]
pub struct AuthorizationRevoked {
    #[topic]
    pub account: Address,
}

/// Emitted once when a revoked account's test authorization is restored.
#[contractevent]
pub struct AuthorizationRestored {
    #[topic]
    pub account: Address,
}

/// Default immutable total mint ceiling applied by [`TestTokenContract::initialize`].
///
/// The default is `i128::MAX` so legacy callers that only pass `admin`
/// (deployment scripts, rehearsal tooling, and `upto-session` test helpers)
/// keep working unchanged. This ceiling is test-only: it bounds accidental
/// testnet minting and is not an economic guarantee.
pub const DEFAULT_MINT_CEILING: i128 = i128::MAX;

// SEP-41 transfer event: topics `("transfer", from, to)`, data `amount` as a
// bare `i128`. Published once for each successful [`TestTokenContract::transfer`]
// and never for a rejected one. Utility-only: it describes synthetic balances.
#[contractevent(topics = ["transfer"], data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transfer {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

/// Fixed precision of the local test token. It cannot be changed.
pub const TEST_TOKEN_DECIMALS: u32 = 7;

#[contract]
pub struct TestTokenContract;

#[contractimpl]
impl TestTokenContract {
    pub fn initialize(env: Env, admin: Address) -> Result<(), TokenError> {
        Self::initialize_with_ceiling(env, admin, DEFAULT_MINT_CEILING)
    }

    /// One-time initialization with an immutable, positive total mint ceiling.
    ///
    /// The ceiling is bound at initialization and can never change. Passing a
    /// non-positive ceiling is rejected so a misconfiguration cannot silently
    /// disable minting or enable unbounded issuance.
    pub fn initialize_with_ceiling(
        env: Env,
        admin: Address,
        ceiling: i128,
    ) -> Result<(), TokenError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(TokenError::AlreadyInitialized);
        }
        if ceiling <= 0 {
            return Err(TokenError::InvalidAmount);
        }

        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::MintCeiling, &ceiling);
        env.storage().instance().set(&DataKey::TotalSupply, &0_i128);

        Ok(())
    }

    pub fn mint(env: Env, to: Address, amount: i128) -> Result<(), TokenError> {
        let admin = read_admin(&env)?;

        validate_positive_amount(amount)?;
        admin.require_auth();
        require_authorized(&env, &to)?;

        // Checked supply accounting: the ceiling and overflow are validated
        // before any balance write so a rejected mint leaves total supply and
        // every balance unchanged.
        let current_supply = read_total_supply(&env);
        let next_supply = current_supply
            .checked_add(amount)
            .ok_or(TokenError::MintCeilingExceeded)?;
        if next_supply > read_mint_ceiling(&env) {
            return Err(TokenError::MintCeilingExceeded);
        }

        credit(&env, &to, amount)?;
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &next_supply);

        Ok(())
    }

    /// Immutable test-only total mint ceiling configured at initialization.
    pub fn mint_ceiling(env: Env) -> i128 {
        read_mint_ceiling(&env)
    }

    /// Sum of all successful mint amounts since initialization.
    pub fn total_supply(env: Env) -> i128 {
        read_total_supply(&env)
    }

    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) -> Result<(), TokenError> {
        validate_positive_amount(amount)?;
        from.require_auth();
        require_authorized(&env, &from)?;
        require_authorized(&env, &to)?;
        debit(&env, &from, amount)?;
        credit(&env, &to, amount)?;
        Transfer { from, to, amount }.publish(&env);

        Ok(())
    }

    /// Admin-only, test-only helper: revokes `account`'s authorization so it can
    /// neither send, receive nor be minted to. Balances and total supply are
    /// never modified. Returns `true` when the state changed and `false` when
    /// the account was already revoked (repeat calls are no-ops that emit no
    /// event). This mirrors a Stellar Asset Contract authorization flag for
    /// synthetic test assets only; it is not a production compliance control.
    pub fn revoke_authorization(env: Env, account: Address) -> Result<bool, TokenError> {
        read_admin(&env)?.require_auth();
        let key = DataKey::Revoked(account.clone());
        if env.storage().persistent().has(&key) {
            return Ok(false);
        }
        env.storage().persistent().set(&key, &true);
        AuthorizationRevoked { account }.publish(&env);
        Ok(true)
    }

    /// Admin-only, test-only counterpart of [`Self::revoke_authorization`].
    /// Returns `true` when a revocation was cleared and `false` when the
    /// account was not revoked.
    pub fn restore_authorization(env: Env, account: Address) -> Result<bool, TokenError> {
        read_admin(&env)?.require_auth();
        let key = DataKey::Revoked(account.clone());
        if !env.storage().persistent().has(&key) {
            return Ok(false);
        }
        env.storage().persistent().remove(&key);
        AuthorizationRestored { account }.publish(&env);
        Ok(true)
    }

    /// Whether `account` is currently authorized (accounts default to authorized).
    pub fn is_authorized(env: Env, account: Address) -> bool {
        !env.storage().persistent().has(&DataKey::Revoked(account))
    }

    /// Sets the allowance `spender` may move out of `from`'s balance.
    ///
    /// Behavior matrix (deterministic, test-only):
    /// - `amount < 0` fails with `InvalidAmount`.
    /// - `amount == 0` clears the allowance regardless of `expiration_ledger`.
    /// - `amount > 0` requires `expiration_ledger >= current ledger`, otherwise
    ///   `InvalidExpiration`.
    /// - A later approval replaces the earlier one entirely (it does not add).
    ///
    /// Approving never moves balances or changes total supply.
    pub fn approve(
        env: Env,
        from: Address,
        spender: Address,
        amount: i128,
        expiration_ledger: u32,
    ) -> Result<(), TokenError> {
        if amount < 0 {
            return Err(TokenError::InvalidAmount);
        }
        from.require_auth();

        let key = DataKey::Allowance(from, spender);
        if amount == 0 {
            env.storage().persistent().remove(&key);
            return Ok(());
        }
        if expiration_ledger < env.ledger().sequence() {
            return Err(TokenError::InvalidExpiration);
        }
        env.storage().persistent().set(
            &key,
            &AllowanceValue {
                amount,
                expiration_ledger,
            },
        );
        Ok(())
    }

    /// Spendable allowance of `spender` over `from`. Returns 0 when none was
    /// granted, it was cleared, fully spent, or has expired.
    pub fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        read_live_allowance(&env, &from, &spender)
    }

    /// Moves `amount` from `from` to `to` using `spender`'s allowance.
    ///
    /// Checks run in a fixed order and every failure leaves balances and the
    /// allowance untouched: amount (`InvalidAmount`), spender auth, allowance
    /// expiry (`AllowanceExpired`), allowance size (`InsufficientAllowance`),
    /// then balance (`InsufficientBalance`). The allowance is decremented by
    /// exactly `amount`; an exhausted allowance is removed.
    pub fn transfer_from(
        env: Env,
        spender: Address,
        from: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), TokenError> {
        validate_positive_amount(amount)?;
        spender.require_auth();

        let key = DataKey::Allowance(from.clone(), spender);
        let allowance: AllowanceValue = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(TokenError::InsufficientAllowance)?;
        if allowance.expiration_ledger < env.ledger().sequence() {
            return Err(TokenError::AllowanceExpired);
        }
        let remaining = allowance
            .amount
            .checked_sub(amount)
            .filter(|remaining| *remaining >= 0)
            .ok_or(TokenError::InsufficientAllowance)?;

        require_authorized(&env, &from)?;
        require_authorized(&env, &to)?;
        debit(&env, &from, amount)?;
        credit(&env, &to, amount)?;

        if remaining == 0 {
            env.storage().persistent().remove(&key);
        } else {
            env.storage().persistent().set(
                &key,
                &AllowanceValue {
                    amount: remaining,
                    expiration_ledger: allowance.expiration_ledger,
                },
            );
        }
        Ok(())
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        read_balance(&env, &id)
    }

    pub fn decimals() -> u32 {
        TEST_TOKEN_DECIMALS
    }

    // Always rejects, including the current value, before any authorization,
    // storage write or event. Plain comment: doc comments are embedded in the
    // WASM spec and count against the size budget.
    pub fn set_decimals(env: Env, _decimals: u32) {
        panic_with_error!(&env, TokenError::InvalidAmount);
    }

    pub fn name(env: Env) -> String {
        String::from_str(&env, "LumenBazaar Test Token")
    }

    pub fn symbol(env: Env) -> String {
        String::from_str(&env, "LBT")
    }

    pub fn utility_only(_env: Env) -> bool {
        true
    }
}

fn require_authorized(env: &Env, account: &Address) -> Result<(), TokenError> {
    if env
        .storage()
        .persistent()
        .has(&DataKey::Revoked(account.clone()))
    {
        return Err(TokenError::AccountNotAuthorized);
    }
    Ok(())
}

fn read_admin(env: &Env) -> Result<Address, TokenError> {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(TokenError::NotInitialized)
}

fn read_mint_ceiling(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::MintCeiling)
        .unwrap_or(DEFAULT_MINT_CEILING)
}

fn read_total_supply(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::TotalSupply)
        .unwrap_or(0)
}

fn read_live_allowance(env: &Env, from: &Address, spender: &Address) -> i128 {
    match env
        .storage()
        .persistent()
        .get::<_, AllowanceValue>(&DataKey::Allowance(from.clone(), spender.clone()))
    {
        Some(value) if value.expiration_ledger >= env.ledger().sequence() => value.amount,
        _ => 0,
    }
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

fn validate_positive_amount(amount: i128) -> Result<(), TokenError> {
    if amount <= 0 {
        return Err(TokenError::InvalidAmount);
    }

    Ok(())
}

fn credit(env: &Env, account: &Address, amount: i128) -> Result<(), TokenError> {
    let balance = read_balance(env, account);
    let updated = balance
        .checked_add(amount)
        .ok_or(TokenError::BalanceOverflow)?;

    write_balance(env, account, updated);
    Ok(())
}

fn debit(env: &Env, account: &Address, amount: i128) -> Result<(), TokenError> {
    let balance = read_balance(env, account);

    if balance < amount {
        return Err(TokenError::InsufficientBalance);
    }

    write_balance(env, account, balance - amount);
    Ok(())
}

#[cfg(test)]
mod test;
