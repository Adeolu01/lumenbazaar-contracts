// Native asset rejection tests for the policy-wallet example.
//
// The example wallet never special-cases the native (XLM) Stellar Asset
// Contract. A payment in the native asset is denied for exactly the same
// reason as any other asset that is not on the agent's `allowed_assets`
// list: `AssetNotAllowed`. These tests pin that behavior across every
// decision entry point, show that a denial consumes no counters or nonces,
// and show that the rejection is lifted only by an explicit owner allowlist.
//
// The contract IDs below are the well-known public native asset contract
// addresses for testnet and pubnet. They are public identifiers, not secrets.

use super::*;

const NATIVE_TESTNET: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const NATIVE_PUBNET: &str = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";

fn native_assets(env: &Env) -> [Address; 2] {
    [
        Address::from_str(env, NATIVE_TESTNET),
        Address::from_str(env, NATIVE_PUBNET),
    ]
}

fn denied(denial_reason: PolicyDenialReason) -> PolicyPreviewResult {
    PolicyPreviewResult {
        allowed: false,
        denial_reason,
    }
}

#[test]
fn native_asset_is_denied_by_every_decision_entry_point() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, agent, seller, asset, _owner, resource_hash) = initialized_wallet(&env);
    set_standard_policy(&env, &client, &agent, &seller, &asset, &resource_hash);
    let nonce = BytesN::from_array(&env, &[7; 32]);

    for native in native_assets(&env) {
        assert_eq!(
            client.preview_payment(&agent, &seller, &native, &50, &resource_hash),
            denied(PolicyDenialReason::AssetNotAllowed)
        );
        assert_eq!(
            client.try_check_payment(&agent, &seller, &native, &50, &resource_hash),
            Err(Ok(PolicyWalletError::AssetNotAllowed))
        );
        assert_eq!(
            client.try_authorize_payment(&agent, &seller, &native, &50, &resource_hash),
            Err(Ok(PolicyWalletError::AssetNotAllowed))
        );
        assert_eq!(
            client.try_authorize_payment_with_nonce(
                &agent,
                &seller,
                &native,
                &50,
                &resource_hash,
                &nonce
            ),
            Err(Ok(PolicyWalletError::AssetNotAllowed))
        );
    }
}

#[test]
fn native_asset_denial_is_independent_of_amount_boundaries() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, agent, seller, asset, _owner, resource_hash) = initialized_wallet(&env);
    set_standard_policy(&env, &client, &agent, &seller, &asset, &resource_hash);
    let [native, _] = native_assets(&env);

    // Smallest valid, exactly the per-payment cap, and a rejected cap+1.
    for amount in [1_i128, 75] {
        assert_eq!(
            client.preview_payment(&agent, &seller, &native, &amount, &resource_hash),
            denied(PolicyDenialReason::AssetNotAllowed)
        );
        // The same request in the allowlisted asset is allowed, so the
        // denial is attributable to the asset alone.
        assert!(
            client
                .preview_payment(&agent, &seller, &asset, &amount, &resource_hash)
                .allowed
        );
    }
    // Amount checks run before the asset check, so an over-cap native request
    // reports the amount denial, not the asset denial.
    assert_eq!(
        client.preview_payment(&agent, &seller, &native, &76, &resource_hash),
        denied(PolicyDenialReason::AmountExceedsPaymentCap)
    );
}

#[test]
fn native_asset_denials_consume_no_counters_and_repeat_identically() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, agent, seller, asset, _owner, resource_hash) = initialized_wallet(&env);
    set_standard_policy(&env, &client, &agent, &seller, &asset, &resource_hash);
    let [native, _] = native_assets(&env);

    for _ in 0..3 {
        assert_eq!(
            client.try_authorize_payment(&agent, &seller, &native, &50, &resource_hash),
            Err(Ok(PolicyWalletError::AssetNotAllowed))
        );
    }

    assert_eq!(client.spent_today(&agent), 0);
    assert_eq!(client.spent_today_seller(&agent, &seller), 0);
    assert_eq!(client.spent_today_asset(&agent, &native), 0);
    assert_eq!(client.spent_today_resource(&agent, &resource_hash), 0);
    assert_eq!(client.authorized_count_today(&agent), 0);
}

#[test]
fn rejected_native_asset_request_does_not_consume_its_nonce() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, agent, seller, asset, _owner, resource_hash) = initialized_wallet(&env);
    set_standard_policy(&env, &client, &agent, &seller, &asset, &resource_hash);
    let [native, _] = native_assets(&env);
    let nonce = BytesN::from_array(&env, &[9; 32]);

    assert_eq!(
        client.try_authorize_payment_with_nonce(
            &agent,
            &seller,
            &native,
            &50,
            &resource_hash,
            &nonce
        ),
        Err(Ok(PolicyWalletError::AssetNotAllowed))
    );
    assert_eq!(client.get_authorization_nonce(&agent, &nonce), None);

    // The same nonce is still usable for a legitimate request, and is a first
    // use (not a replay), then replays deterministically without re-spending.
    let first =
        client.authorize_payment_with_nonce(&agent, &seller, &asset, &50, &resource_hash, &nonce);
    assert!(!first.replayed);
    let second =
        client.authorize_payment_with_nonce(&agent, &seller, &asset, &50, &resource_hash, &nonce);
    assert!(second.replayed);
    assert_eq!(client.spent_today(&agent), 50);
    assert_eq!(client.authorized_count_today(&agent), 1);

    // Reusing the nonce for the native asset is a distinct request, so the
    // stored record wins: it fails as a replay conflict and never overwrites it.
    assert_eq!(
        client.try_authorize_payment_with_nonce(
            &agent,
            &seller,
            &native,
            &50,
            &resource_hash,
            &nonce
        ),
        Err(Ok(PolicyWalletError::ReplayConflict))
    );
    assert_eq!(client.spent_today(&agent), 50);
}

#[test]
fn native_asset_stays_denied_through_the_validity_window_and_after_expiry() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, agent, seller, asset, _owner, resource_hash) = initialized_wallet(&env);
    set_standard_policy(&env, &client, &agent, &seller, &asset, &resource_hash);
    let [native, _] = native_assets(&env);

    // The standard policy is valid through ledger 100 inclusive.
    for ledger in [0_u32, 50, 100] {
        env.ledger().set_sequence_number(ledger);
        assert_eq!(
            client.preview_payment(&agent, &seller, &native, &10, &resource_hash),
            denied(PolicyDenialReason::AssetNotAllowed)
        );
    }

    // After expiry the policy-level denial takes precedence.
    env.ledger().set_sequence_number(101);
    assert_eq!(
        client.preview_payment(&agent, &seller, &native, &10, &resource_hash),
        denied(PolicyDenialReason::PolicyExpired)
    );
}

#[test]
fn native_asset_is_accepted_only_after_explicit_owner_allowlisting() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, agent, seller, asset, _owner, resource_hash) = initialized_wallet(&env);
    set_standard_policy(&env, &client, &agent, &seller, &asset, &resource_hash);
    let [native, _] = native_assets(&env);

    assert_eq!(
        client.preview_payment(&agent, &seller, &native, &10, &resource_hash),
        denied(PolicyDenialReason::AssetNotAllowed)
    );

    // The rejection is allowlist based, not a hard-coded special case: the
    // owner must name the native asset explicitly to permit it.
    let revision = client.get_policy_revision(&agent);
    client.set_policy(
        &standard_policy(&env, &agent, &seller, &native, &resource_hash, 100),
        &revision,
    );
    assert!(
        client
            .preview_payment(&agent, &seller, &native, &10, &resource_hash)
            .allowed
    );
    // The previous asset is no longer allowed after the replacement.
    assert_eq!(
        client.preview_payment(&agent, &seller, &asset, &10, &resource_hash),
        denied(PolicyDenialReason::AssetNotAllowed)
    );
}
