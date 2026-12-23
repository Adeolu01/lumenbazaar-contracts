// Cross-contract call allowlist tests for the example policy wallet.
//
// Covers allowed, denied, boundary, expiry, revocation, authorization and
// replay behavior. All addresses are synthetic and generated per test. The
// file is self-contained (no `upto-session` dependency) so it exercises the
// allowlist boundary in isolation.

use crate::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _},
    vec, Address, BytesN, Env,
};

const POLICY_START: u32 = 10;
const POLICY_END: u32 = 100;

struct Wallet {
    env: Env,
    contract_id: Address,
    agent: Address,
    seller: Address,
    asset: Address,
    resource_hash: BytesN<32>,
}

impl Wallet {
    fn client(&self) -> PolicyWalletExampleContractClient<'_> {
        PolicyWalletExampleContractClient::new(&self.env, &self.contract_id)
    }

    fn target(&self) -> Address {
        Address::generate(&self.env)
    }

    fn set_ledger(&self, sequence: u32) {
        self.env
            .ledger()
            .with_mut(|info| info.sequence_number = sequence);
    }
}

fn wallet() -> Wallet {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(PolicyWalletExampleContract, ());
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let seller = Address::generate(&env);
    let asset = Address::generate(&env);
    let resource_hash = BytesN::from_array(&env, &[7; 32]);
    env.ledger().with_mut(|info| info.sequence_number = 20);

    let w = Wallet {
        env,
        contract_id,
        agent,
        seller,
        asset,
        resource_hash,
    };
    let client = w.client();
    client.initialize(&owner, &Address::generate(&w.env));
    client.set_policy(&policy(&w), &0);
    w
}

fn policy(w: &Wallet) -> SpendingPolicy {
    SpendingPolicy {
        agent: w.agent.clone(),
        max_amount_per_payment: 75,
        max_amount_per_day: 100,
        max_authorizations_per_day: 10,
        valid_from_ledger: POLICY_START,
        valid_until_ledger: POLICY_END,
        allowed_sellers: vec![&w.env, w.seller.clone()],
        allowed_assets: vec![&w.env, w.asset.clone()],
        allowed_resource_hashes: vec![&w.env, w.resource_hash.clone()],
        seller_limits: vec![&w.env],
        asset_limits: vec![
            &w.env,
            AssetSpendingLimit {
                asset: w.asset.clone(),
                max_amount_per_payment: 75,
                max_amount_per_day: 100,
            },
        ],
        resource_limits: vec![&w.env],
        revision: 0,
    }
}

#[test]
fn no_allowlist_denies_every_target_fail_closed() {
    let w = wallet();
    let c = w.client();
    let target = w.target();

    assert_eq!(c.get_call_allowlist(&w.agent).len(), 0);
    assert_eq!(
        c.try_check_call_target(&w.agent, &target),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
    let preview = c.preview_call_target(&w.agent, &target);
    assert!(!preview.allowed);
    assert_eq!(
        preview.denial_reason,
        PolicyDenialReason::CallTargetNotAllowed
    );
    assert_eq!(
        c.try_authorize_call(&w.agent, &target),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
}

#[test]
fn allowed_target_passes_and_unlisted_target_is_denied() {
    let w = wallet();
    let c = w.client();
    let allowed = w.target();
    let other = w.target();
    c.set_call_allowlist(&w.agent, &vec![&w.env, allowed.clone()]);

    c.check_call_target(&w.agent, &allowed);
    let preview = c.preview_call_target(&w.agent, &allowed);
    assert!(preview.allowed);
    assert_eq!(preview.denial_reason, PolicyDenialReason::None);
    c.authorize_call(&w.agent, &allowed);

    assert_eq!(
        c.try_check_call_target(&w.agent, &other),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
    assert_eq!(
        c.preview_call_target(&w.agent, &other).denial_reason,
        PolicyDenialReason::CallTargetNotAllowed
    );
}

#[test]
fn configured_session_contract_is_not_implicitly_allowed() {
    let w = wallet();
    let c = w.client();
    let session = c.get_config().upto_session_contract;

    assert_eq!(
        c.try_check_call_target(&w.agent, &session),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
    c.set_call_allowlist(&w.agent, &vec![&w.env, session.clone()]);
    c.check_call_target(&w.agent, &session);
}

#[test]
fn allowlist_is_isolated_per_agent() {
    let w = wallet();
    let c = w.client();
    let other_agent = Address::generate(&w.env);
    let mut other_policy = policy(&w);
    other_policy.agent = other_agent.clone();
    c.set_policy(&other_policy, &0);

    let target = w.target();
    c.set_call_allowlist(&w.agent, &vec![&w.env, target.clone()]);

    c.check_call_target(&w.agent, &target);
    assert_eq!(
        c.try_check_call_target(&other_agent, &target),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
}

#[test]
fn set_call_allowlist_replaces_and_empty_list_clears() {
    let w = wallet();
    let c = w.client();
    let first = w.target();
    let second = w.target();

    c.set_call_allowlist(&w.agent, &vec![&w.env, first.clone()]);
    c.set_call_allowlist(&w.agent, &vec![&w.env, second.clone()]);
    assert_eq!(c.get_call_allowlist(&w.agent), vec![&w.env, second.clone()]);
    assert_eq!(
        c.try_check_call_target(&w.agent, &first),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );

    c.set_call_allowlist(&w.agent, &vec![&w.env]);
    assert_eq!(c.get_call_allowlist(&w.agent).len(), 0);
    assert_eq!(
        c.try_check_call_target(&w.agent, &second),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
}

#[test]
fn allowlist_size_boundary() {
    let w = wallet();
    let c = w.client();

    let mut at_limit = vec![&w.env];
    for _ in 0..MAX_ALLOWED_CALL_TARGETS {
        at_limit.push_back(w.target());
    }
    c.set_call_allowlist(&w.agent, &at_limit);
    assert_eq!(
        c.get_call_allowlist(&w.agent).len(),
        MAX_ALLOWED_CALL_TARGETS
    );

    let mut over_limit = at_limit.clone();
    over_limit.push_back(w.target());
    assert_eq!(
        c.try_set_call_allowlist(&w.agent, &over_limit),
        Err(Ok(PolicyWalletError::InvalidCallAllowlist))
    );
    // A rejected update leaves the previous allowlist intact.
    assert_eq!(c.get_call_allowlist(&w.agent), at_limit);
}

#[test]
fn invalid_allowlists_are_rejected() {
    let w = wallet();
    let c = w.client();
    let target = w.target();

    // Duplicate targets.
    assert_eq!(
        c.try_set_call_allowlist(&w.agent, &vec![&w.env, target.clone(), target.clone()]),
        Err(Ok(PolicyWalletError::InvalidCallAllowlist))
    );
    // The wallet itself can never be a call target.
    assert_eq!(
        c.try_set_call_allowlist(&w.agent, &vec![&w.env, w.contract_id.clone()]),
        Err(Ok(PolicyWalletError::InvalidCallAllowlist))
    );
    assert_eq!(c.get_call_allowlist(&w.agent).len(), 0);
}

#[test]
fn wallet_address_is_denied_even_if_storage_lists_it() {
    let w = wallet();
    let c = w.client();
    w.env.as_contract(&w.contract_id, || {
        w.env.storage().instance().set(
            &DataKey::CallAllowlist(w.agent.clone()),
            &vec![&w.env, w.contract_id.clone()],
        );
    });
    assert_eq!(
        c.try_check_call_target(&w.agent, &w.contract_id),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
}

#[test]
fn allowlist_requires_an_existing_unrevoked_policy() {
    let w = wallet();
    let c = w.client();
    let unknown = Address::generate(&w.env);
    let target = w.target();

    assert_eq!(
        c.try_set_call_allowlist(&unknown, &vec![&w.env, target.clone()]),
        Err(Ok(PolicyWalletError::PolicyNotFound))
    );
    assert_eq!(
        c.try_check_call_target(&unknown, &target),
        Err(Ok(PolicyWalletError::PolicyNotFound))
    );
}

#[test]
fn set_call_allowlist_requires_owner_authorization() {
    // No mocked auths: config and policy are seeded directly so only the
    // owner's authorization is under test.
    let env = Env::default();
    let contract_id = env.register(PolicyWalletExampleContract, ());
    let c = PolicyWalletExampleContractClient::new(&env, &contract_id);
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let target = Address::generate(&env);
    env.ledger().with_mut(|info| info.sequence_number = 20);
    let w = Wallet {
        env: env.clone(),
        contract_id: contract_id.clone(),
        agent: agent.clone(),
        seller: Address::generate(&env),
        asset: Address::generate(&env),
        resource_hash: BytesN::from_array(&env, &[7; 32]),
    };
    env.as_contract(&contract_id, || {
        env.storage().instance().set(
            &DataKey::Config,
            &WalletConfig {
                owner: owner.clone(),
                upto_session_contract: Address::generate(&env),
                initialized_at_ledger: 1,
                example_only: true,
            },
        );
        env.storage()
            .instance()
            .set(&DataKey::Policy(agent.clone()), &policy(&w));
    });

    assert!(c
        .try_set_call_allowlist(&agent, &vec![&env, target.clone()])
        .is_err());
    assert_eq!(c.get_call_allowlist(&agent).len(), 0);

    env.mock_all_auths();
    c.set_call_allowlist(&agent, &vec![&env, target.clone()]);
    assert_eq!(c.get_call_allowlist(&agent), vec![&env, target]);
}

#[test]
fn authorize_call_requires_agent_authorization_and_emits_event() {
    let w = wallet();
    let c = w.client();
    let target = w.target();
    c.set_call_allowlist(&w.agent, &vec![&w.env, target.clone()]);

    let before = w.env.events().all().events().len();
    c.authorize_call(&w.agent, &target);
    assert_eq!(w.env.events().all().events().len(), before + 1);

    let auths = w.env.auths();
    assert!(auths.iter().any(|(address, _)| *address == w.agent));
}

#[test]
fn repeated_authorization_is_deterministic_and_leaves_payment_state_unchanged() {
    let w = wallet();
    let c = w.client();
    let target = w.target();
    c.set_call_allowlist(&w.agent, &vec![&w.env, target.clone()]);

    for _ in 0..5 {
        c.authorize_call(&w.agent, &target);
    }
    // Replaying never consumes payment limits or counters.
    assert_eq!(c.spent_today(&w.agent), 0);
    assert_eq!(c.authorized_count_today(&w.agent), 0);
    assert_eq!(c.get_call_allowlist(&w.agent), vec![&w.env, target]);
}

#[test]
fn payments_do_not_widen_or_consume_call_allowlist_state() {
    let w = wallet();
    let c = w.client();
    let target = w.target();
    c.set_call_allowlist(&w.agent, &vec![&w.env, target.clone()]);

    c.authorize_payment(&w.agent, &w.seller, &w.asset, &50, &w.resource_hash);
    assert_eq!(c.spent_today(&w.agent), 50);
    assert_eq!(c.authorized_count_today(&w.agent), 1);
    // An authorized payment does not allow arbitrary call targets.
    assert_eq!(
        c.try_check_call_target(&w.agent, &w.seller),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
    c.check_call_target(&w.agent, &target);
}

#[test]
fn call_authorization_respects_policy_validity_window() {
    let w = wallet();
    let c = w.client();
    let target = w.target();
    c.set_call_allowlist(&w.agent, &vec![&w.env, target.clone()]);

    // Before the window opens.
    w.set_ledger(POLICY_START - 1);
    assert_eq!(
        c.try_check_call_target(&w.agent, &target),
        Err(Ok(PolicyWalletError::PolicyNotActive))
    );
    assert_eq!(
        c.preview_call_target(&w.agent, &target).denial_reason,
        PolicyDenialReason::PolicyNotActive
    );

    // Inclusive boundaries are allowed.
    w.set_ledger(POLICY_START);
    c.check_call_target(&w.agent, &target);
    w.set_ledger(POLICY_END);
    c.check_call_target(&w.agent, &target);

    // One ledger past expiry is denied, and the allowlist survives for audit.
    w.set_ledger(POLICY_END + 1);
    assert_eq!(
        c.try_authorize_call(&w.agent, &target),
        Err(Ok(PolicyWalletError::PolicyExpired))
    );
    assert_eq!(
        c.preview_call_target(&w.agent, &target).denial_reason,
        PolicyDenialReason::PolicyExpired
    );
    assert_eq!(c.get_call_allowlist(&w.agent).len(), 1);
}

#[test]
fn revoking_policy_clears_allowlist_and_denies_calls() {
    let w = wallet();
    let c = w.client();
    let target = w.target();
    c.set_call_allowlist(&w.agent, &vec![&w.env, target.clone()]);
    c.check_call_target(&w.agent, &target);

    c.revoke_policy(&w.agent);

    assert_eq!(
        c.try_check_call_target(&w.agent, &target),
        Err(Ok(PolicyWalletError::PolicyRevoked))
    );
    assert_eq!(
        c.preview_call_target(&w.agent, &target).denial_reason,
        PolicyDenialReason::PolicyRevoked
    );
    assert_eq!(c.get_call_allowlist(&w.agent).len(), 0);
    assert_eq!(
        c.try_set_call_allowlist(&w.agent, &vec![&w.env, target.clone()]),
        Err(Ok(PolicyWalletError::PolicyRevoked))
    );

    // Re-granting the policy does not resurrect the old allowlist.
    c.set_policy(&policy(&w), &0);
    assert_eq!(
        c.try_check_call_target(&w.agent, &target),
        Err(Ok(PolicyWalletError::CallTargetNotAllowed))
    );
}

#[test]
fn allowlist_persists_across_ledger_advance() {
    let w = wallet();
    let c = w.client();
    let target = w.target();
    c.set_call_allowlist(&w.agent, &vec![&w.env, target.clone()]);

    // Simulate a long gap (restart) inside the policy window, including a
    // new ledger day, and confirm the decision is unchanged.
    w.set_ledger(POLICY_END);
    c.check_call_target(&w.agent, &target);
    assert_eq!(c.get_call_allowlist(&w.agent), vec![&w.env, target]);
}
