// Allowance behavior matrix for the test-token utility.
//
// Every case uses synthetic generated addresses. The matrix pins the
// documented, deterministic behavior of `approve`, `allowance` and
// `transfer_from`, and asserts that rejected calls never change balances,
// total supply or the stored allowance.

use crate::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{Address, Env};

struct Fixture {
    env: Env,
    contract_id: Address,
    owner: Address,
    spender: Address,
    receiver: Address,
}

impl Fixture {
    fn client(&self) -> TestTokenContractClient<'_> {
        TestTokenContractClient::new(&self.env, &self.contract_id)
    }
}

fn fixture(balance: i128) -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(TestTokenContract, ());
    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);
    let receiver = Address::generate(&env);
    {
        let client = TestTokenContractClient::new(&env, &contract_id);
        client.initialize(&admin);
        if balance > 0 {
            client.mint(&owner, &balance);
        }
    }
    Fixture {
        env,
        contract_id,
        owner,
        spender,
        receiver,
    }
}

fn set_ledger(env: &Env, sequence: u32) {
    env.ledger()
        .with_mut(|info| info.sequence_number = sequence);
}

fn assert_unchanged(f: &Fixture, owner_balance: i128, receiver_balance: i128, supply: i128) {
    let c = f.client();
    assert_eq!(c.balance(&f.owner), owner_balance);
    assert_eq!(c.balance(&f.receiver), receiver_balance);
    assert_eq!(c.total_supply(), supply);
}

#[test]
fn allowance_defaults_to_zero_and_is_directional() {
    let f = fixture(100);
    let c = f.client();
    assert_eq!(c.allowance(&f.owner, &f.spender), 0);

    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &40, &20);
    assert_eq!(c.allowance(&f.owner, &f.spender), 40);
    // The reverse direction and unrelated pairs are independent.
    assert_eq!(c.allowance(&f.spender, &f.owner), 0);
    assert_eq!(c.allowance(&f.owner, &f.receiver), 0);
}

#[test]
fn approve_replaces_instead_of_accumulating() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &40, &20);
    c.approve(&f.owner, &f.spender, &15, &30);
    assert_eq!(c.allowance(&f.owner, &f.spender), 15);
}

#[test]
fn approve_does_not_move_balances_or_supply() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &1_000, &20);
    assert_unchanged(&f, 100, 0, 100);
}

#[test]
fn approve_boundary_inputs() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);

    // Negative amounts are rejected and never stored.
    assert_eq!(
        c.try_approve(&f.owner, &f.spender, &-1, &20),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(
        c.try_approve(&f.owner, &f.spender, &i128::MIN, &20),
        Err(Ok(TokenError::InvalidAmount))
    );

    // Expiration strictly in the past is rejected for a positive amount.
    assert_eq!(
        c.try_approve(&f.owner, &f.spender, &5, &9),
        Err(Ok(TokenError::InvalidExpiration))
    );
    assert_eq!(c.allowance(&f.owner, &f.spender), 0);

    // Expiration equal to the current ledger is the inclusive lower bound.
    c.approve(&f.owner, &f.spender, &5, &10);
    assert_eq!(c.allowance(&f.owner, &f.spender), 5);

    // The maximum amount is representable.
    c.approve(&f.owner, &f.spender, &i128::MAX, &u32::MAX);
    assert_eq!(c.allowance(&f.owner, &f.spender), i128::MAX);
}

#[test]
fn approve_zero_clears_allowance_even_with_stale_expiration() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &40, &20);
    c.approve(&f.owner, &f.spender, &0, &0);
    assert_eq!(c.allowance(&f.owner, &f.spender), 0);
    assert_eq!(
        c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &1),
        Err(Ok(TokenError::InsufficientAllowance))
    );
}

#[test]
fn approve_requires_owner_authorization() {
    let env = Env::default();
    let contract_id = env.register(TestTokenContract, ());
    let client = TestTokenContractClient::new(&env, &contract_id);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);

    // No mocked auths: the owner has not authorized the approval.
    assert!(client.try_approve(&owner, &spender, &10, &100).is_err());
    assert_eq!(client.allowance(&owner, &spender), 0);
}

#[test]
fn transfer_from_requires_spender_authorization() {
    // No mocked auths: state is seeded directly so only the spender's
    // authorization is under test.
    let env = Env::default();
    let contract_id = env.register(TestTokenContract, ());
    let client = TestTokenContractClient::new(&env, &contract_id);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);
    let receiver = Address::generate(&env);
    env.as_contract(&contract_id, || {
        write_balance(&env, &owner, 100);
        env.storage().persistent().set(
            &DataKey::Allowance(owner.clone(), spender.clone()),
            &AllowanceValue {
                amount: 50,
                expiration_ledger: 100,
            },
        );
    });

    assert!(client
        .try_transfer_from(&spender, &owner, &receiver, &10)
        .is_err());
    assert_eq!(client.balance(&owner), 100);
    assert_eq!(client.balance(&receiver), 0);
    assert_eq!(client.allowance(&owner, &spender), 50);

    // With the spender's authorization the same call succeeds.
    env.mock_all_auths();
    client.transfer_from(&spender, &owner, &receiver, &10);
    assert_eq!(client.balance(&receiver), 10);
    assert_eq!(client.allowance(&owner, &spender), 40);
}

#[test]
fn transfer_from_consumes_allowance_exactly() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &50, &20);

    c.transfer_from(&f.spender, &f.owner, &f.receiver, &20);
    assert_unchanged(&f, 80, 20, 100);
    assert_eq!(c.allowance(&f.owner, &f.spender), 30);

    // Repeated call decrements again; the call is not idempotent.
    c.transfer_from(&f.spender, &f.owner, &f.receiver, &20);
    assert_unchanged(&f, 60, 40, 100);
    assert_eq!(c.allowance(&f.owner, &f.spender), 10);

    // Spending the exact remainder exhausts and removes the allowance.
    c.transfer_from(&f.spender, &f.owner, &f.receiver, &10);
    assert_unchanged(&f, 50, 50, 100);
    assert_eq!(c.allowance(&f.owner, &f.spender), 0);
    assert_eq!(
        c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &1),
        Err(Ok(TokenError::InsufficientAllowance))
    );
    assert_unchanged(&f, 50, 50, 100);
}

#[test]
fn transfer_from_rejects_amounts_above_allowance_without_side_effects() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &30, &20);

    assert_eq!(
        c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &31),
        Err(Ok(TokenError::InsufficientAllowance))
    );
    assert_unchanged(&f, 100, 0, 100);
    assert_eq!(c.allowance(&f.owner, &f.spender), 30);

    // The exact allowance is the inclusive boundary.
    c.transfer_from(&f.spender, &f.owner, &f.receiver, &30);
    assert_unchanged(&f, 70, 30, 100);
}

#[test]
fn transfer_from_rejects_invalid_amounts() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &30, &20);

    for amount in [0_i128, -1, i128::MIN] {
        assert_eq!(
            c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &amount),
            Err(Ok(TokenError::InvalidAmount))
        );
    }
    assert_unchanged(&f, 100, 0, 100);
    assert_eq!(c.allowance(&f.owner, &f.spender), 30);
}

#[test]
fn transfer_from_without_allowance_is_rejected() {
    let f = fixture(100);
    let c = f.client();
    assert_eq!(
        c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &1),
        Err(Ok(TokenError::InsufficientAllowance))
    );
    assert_unchanged(&f, 100, 0, 100);
}

#[test]
fn allowance_expires_after_its_inclusive_expiration_ledger() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &50, &15);

    // Last valid ledger: still spendable.
    set_ledger(&f.env, 15);
    assert_eq!(c.allowance(&f.owner, &f.spender), 50);
    c.transfer_from(&f.spender, &f.owner, &f.receiver, &10);

    // One ledger later: reads as zero and spending fails with a distinct error.
    set_ledger(&f.env, 16);
    assert_eq!(c.allowance(&f.owner, &f.spender), 0);
    assert_eq!(
        c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &1),
        Err(Ok(TokenError::AllowanceExpired))
    );
    assert_unchanged(&f, 90, 10, 100);

    // Re-approving after expiry restores spendability from a clean amount.
    c.approve(&f.owner, &f.spender, &5, &30);
    assert_eq!(c.allowance(&f.owner, &f.spender), 5);
    c.transfer_from(&f.spender, &f.owner, &f.receiver, &5);
    assert_unchanged(&f, 85, 15, 100);
}

#[test]
fn allowance_does_not_bypass_balance_check() {
    let f = fixture(10);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &1_000, &20);

    assert_eq!(
        c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &11),
        Err(Ok(TokenError::InsufficientBalance))
    );
    assert_unchanged(&f, 10, 0, 10);
    // A balance failure must not consume allowance.
    assert_eq!(c.allowance(&f.owner, &f.spender), 1_000);
}

#[test]
fn transfer_from_credit_overflow_is_rejected_atomically() {
    let f = fixture(10);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &10, &20);
    f.env.as_contract(&c.address, || {
        write_balance(&f.env, &f.receiver, i128::MAX);
    });

    let result = c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &1);
    assert!(result.is_err());
    // Soroban rolls back the whole invocation on error, so nothing moved.
    assert_eq!(c.balance(&f.owner), 10);
    assert_eq!(c.balance(&f.receiver), i128::MAX);
    assert_eq!(c.allowance(&f.owner, &f.spender), 10);
}

#[test]
fn allowances_are_isolated_per_owner_spender_pair() {
    let f = fixture(100);
    let c = f.client();
    let other_spender = Address::generate(&f.env);
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &40, &20);
    c.approve(&f.owner, &other_spender, &25, &20);

    c.transfer_from(&f.spender, &f.owner, &f.receiver, &40);
    assert_eq!(c.allowance(&f.owner, &f.spender), 0);
    assert_eq!(c.allowance(&f.owner, &other_spender), 25);

    // A spender cannot use another spender's allowance.
    assert_eq!(
        c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &1),
        Err(Ok(TokenError::InsufficientAllowance))
    );
}

#[test]
fn allowance_surface_never_changes_total_supply() {
    let f = fixture(100);
    let c = f.client();
    set_ledger(&f.env, 10);
    c.approve(&f.owner, &f.spender, &60, &20);
    c.transfer_from(&f.spender, &f.owner, &f.receiver, &25);
    let _ = c.try_transfer_from(&f.spender, &f.owner, &f.receiver, &1_000);
    assert_eq!(c.total_supply(), 100);
    assert_eq!(c.balance(&f.owner) + c.balance(&f.receiver), 100);
}
