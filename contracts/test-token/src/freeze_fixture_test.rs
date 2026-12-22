use crate::freeze_fixture::{
    FrozenAccountTokenContract, FrozenAccountTokenContractClient, FrozenTokenError,
};
use soroban_sdk::{testutils::Address as _, testutils::Events as _, Address, Env};

fn setup() -> (Env, FrozenAccountTokenContractClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(FrozenAccountTokenContract, ());
    let client = FrozenAccountTokenContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    client.initialize(&admin);
    (env, client, admin)
}

#[test]
fn initializes_once_and_rejects_uninitialized_admin_calls() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(FrozenAccountTokenContract, ());
    let client = FrozenAccountTokenContractClient::new(&env, &contract_id);
    let account = Address::generate(&env);

    assert_eq!(
        client.try_freeze(&account),
        Err(Ok(FrozenTokenError::NotInitialized))
    );
    assert_eq!(
        client.try_mint(&account, &1),
        Err(Ok(FrozenTokenError::NotInitialized))
    );

    let admin = Address::generate(&env);
    client.initialize(&admin);
    assert_eq!(
        client.try_initialize(&admin),
        Err(Ok(FrozenTokenError::AlreadyInitialized))
    );
}

#[test]
fn accounts_start_active_and_freeze_flag_is_deterministic() {
    let (env, client, _admin) = setup();
    let account = Address::generate(&env);

    assert!(!client.is_frozen(&account));
    client.freeze(&account);
    assert!(client.is_frozen(&account));
    client.unfreeze(&account);
    assert!(!client.is_frozen(&account));
}

#[test]
fn frozen_sender_cannot_transfer_and_state_is_unchanged() {
    let (env, client, _admin) = setup();
    let sender = Address::generate(&env);
    let receiver = Address::generate(&env);
    client.mint(&sender, &100);

    client.freeze(&sender);

    assert_eq!(
        client.try_transfer(&sender, &receiver, &10),
        Err(Ok(FrozenTokenError::AccountFrozen))
    );
    assert_eq!(client.balance(&sender), 100);
    assert_eq!(client.balance(&receiver), 0);
    assert_eq!(client.total_supply(), 100);
}

#[test]
fn frozen_receiver_cannot_receive_and_state_is_unchanged() {
    let (env, client, _admin) = setup();
    let sender = Address::generate(&env);
    let receiver = Address::generate(&env);
    client.mint(&sender, &100);

    client.freeze(&receiver);

    assert_eq!(
        client.try_transfer(&sender, &receiver, &10),
        Err(Ok(FrozenTokenError::AccountFrozen))
    );
    assert_eq!(client.balance(&sender), 100);
    assert_eq!(client.balance(&receiver), 0);
}

#[test]
fn minting_to_a_frozen_account_is_rejected_without_changing_supply() {
    let (env, client, _admin) = setup();
    let account = Address::generate(&env);
    client.mint(&account, &5);
    client.freeze(&account);

    assert_eq!(
        client.try_mint(&account, &7),
        Err(Ok(FrozenTokenError::AccountFrozen))
    );
    assert_eq!(client.balance(&account), 5);
    assert_eq!(client.total_supply(), 5);
}

#[test]
fn freezing_preserves_balance_and_supply_and_unfreezing_restores_transfers() {
    let (env, client, _admin) = setup();
    let sender = Address::generate(&env);
    let receiver = Address::generate(&env);
    client.mint(&sender, &100);

    client.freeze(&sender);
    assert_eq!(client.balance(&sender), 100);
    assert_eq!(client.total_supply(), 100);

    client.unfreeze(&sender);
    client.transfer(&sender, &receiver, &40);

    assert_eq!(client.balance(&sender), 60);
    assert_eq!(client.balance(&receiver), 40);
    assert_eq!(client.total_supply(), 100);
}

#[test]
fn repeated_freeze_and_unfreeze_are_rejected() {
    let (env, client, _admin) = setup();
    let account = Address::generate(&env);

    assert_eq!(
        client.try_unfreeze(&account),
        Err(Ok(FrozenTokenError::NotFrozen))
    );
    client.freeze(&account);
    assert_eq!(
        client.try_freeze(&account),
        Err(Ok(FrozenTokenError::AlreadyFrozen))
    );
    client.unfreeze(&account);
    assert_eq!(
        client.try_unfreeze(&account),
        Err(Ok(FrozenTokenError::NotFrozen))
    );
    assert!(!client.is_frozen(&account));
}

#[test]
fn invalid_and_boundary_amounts_fail_before_freeze_checks_change_anything() {
    let (env, client, _admin) = setup();
    let sender = Address::generate(&env);
    let receiver = Address::generate(&env);
    client.mint(&sender, &10);

    for amount in [0_i128, -1, i128::MIN] {
        assert_eq!(
            client.try_transfer(&sender, &receiver, &amount),
            Err(Ok(FrozenTokenError::InvalidAmount))
        );
        assert_eq!(
            client.try_mint(&sender, &amount),
            Err(Ok(FrozenTokenError::InvalidAmount))
        );
    }
    assert_eq!(
        client.try_transfer(&sender, &receiver, &11),
        Err(Ok(FrozenTokenError::InsufficientBalance))
    );

    // Exact-balance transfer is the boundary that must succeed.
    client.transfer(&sender, &receiver, &10);
    assert_eq!(client.balance(&sender), 0);
    assert_eq!(client.balance(&receiver), 10);
    assert_eq!(client.total_supply(), 10);
}

#[test]
fn mint_overflow_is_rejected_and_leaves_supply_unchanged() {
    let (env, client, _admin) = setup();
    let account = Address::generate(&env);
    let other = Address::generate(&env);
    client.mint(&account, &i128::MAX);

    assert_eq!(
        client.try_mint(&other, &1),
        Err(Ok(FrozenTokenError::BalanceOverflow))
    );
    assert_eq!(client.total_supply(), i128::MAX);
    assert_eq!(client.balance(&other), 0);
}

#[test]
fn freeze_and_unfreeze_require_admin_authorization() {
    let env = Env::default();
    let contract_id = env.register(FrozenAccountTokenContract, ());
    let client = FrozenAccountTokenContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let account = Address::generate(&env);

    env.mock_all_auths();
    client.initialize(&admin);
    client.freeze(&account);

    // Drop the mocked authorizations: no caller may change freeze state.
    env.set_auths(&[]);
    assert!(client.try_unfreeze(&account).is_err());
    assert!(client.is_frozen(&account));
    assert!(client.try_freeze(&Address::generate(&env)).is_err());
}

#[test]
fn each_state_transition_emits_exactly_one_event_and_rejections_emit_none() {
    let (env, client, _admin) = setup();
    let account = Address::generate(&env);

    client.freeze(&account);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&client.address)
            .events()
            .len(),
        1
    );

    let _ = client.try_freeze(&account);
    // A rejected call is rolled back, so only the prior event remains visible
    // from the most recent invocation (none were added).
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&client.address)
            .events()
            .len(),
        0
    );

    client.unfreeze(&account);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&client.address)
            .events()
            .len(),
        1
    );
}

#[test]
fn utility_metadata_is_stable() {
    let (env, client, _admin) = setup();
    assert!(client.utility_only());
    assert_eq!(client.decimals(), 7);
    assert_eq!(client.symbol(), soroban_sdk::String::from_str(&env, "LFZ"));
}
