use proptest::prelude::*;
use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Ledger as _},
    Address, BytesN, Env, Vec,
};
use upto_session::{
    ids, storage, AssetPolicy, CommitmentKind, ContractError, Session, SessionStatus,
    UptoSessionContract,
};

fn session(env: &Env, id_byte: u8, seller: &Address, status: SessionStatus) -> Session {
    Session {
        id: BytesN::from_array(env, &[id_byte; 32]),
        buyer: Address::generate(env),
        seller: seller.clone(),
        asset: Address::generate(env),
        max_amount: 100,
        escrowed_amount: if status == SessionStatus::Open {
            100
        } else {
            0
        },
        settled_amount: if status == SessionStatus::Settled {
            100
        } else {
            0
        },
        expires_at_ledger: 100,
        resource_hash: BytesN::from_array(env, &[id_byte.wrapping_add(1); 32]),
        usage_hash: None,
        status,
        creation_ledger: 1,
        finalized_ledger: None,
        resource_scheme_version: 1,
        usage_scheme_version: None,
    }
}

#[test]
fn counters_follow_model_transitions_without_double_counting() {
    let env = Env::default();
    let contract = env.register(UptoSessionContract, ());
    let seller = Address::generate(&env);

    env.as_contract(&contract, || {
        let mut first = session(&env, 1, &seller, SessionStatus::Open);
        let second = session(&env, 2, &seller, SessionStatus::Open);
        storage::write_session(&env, &first).unwrap();
        storage::write_session(&env, &second).unwrap();
        storage::write_session(&env, &first).unwrap();

        let open = storage::read_session_state_counts(&env);
        assert_eq!(open.open, 2);
        assert_eq!(open.settled, 0);
        assert_eq!(
            storage::read_seller_session_state_counts(&env, &seller),
            open
        );

        first.status = SessionStatus::Settled;
        first.escrowed_amount = 0;
        first.settled_amount = 100;
        storage::write_session(&env, &first).unwrap();
        storage::write_session(&env, &first).unwrap();

        let counts = storage::read_session_state_counts(&env);
        assert_eq!(counts.open, 1);
        assert_eq!(counts.settled, 1);
        assert_eq!(counts.cancelled, 0);
        assert_eq!(
            storage::read_seller_session_state_counts(&env, &seller),
            counts
        );
    });
}

proptest! {
    #[test]
    fn aggregate_counters_match_a_transition_model(transitions in prop::collection::vec(0_u8..5, 1..64)) {
        let env = Env::default();
        let contract = env.register(UptoSessionContract, ());
        let seller = Address::generate(&env);
        env.as_contract(&contract, || {
            let mut stored = session(&env, 9, &seller, SessionStatus::Open);
            storage::write_session(&env, &stored).unwrap();
            let mut expected = [1_u64, 0, 0, 0, 0];

            for target in transitions {
                let next = match target {
                    0 => SessionStatus::Open,
                    1 => SessionStatus::Settled,
                    2 => SessionStatus::Cancelled,
                    3 => SessionStatus::Expired,
                    _ => SessionStatus::Rejected,
                };
                let previous_index = match stored.status {
                    SessionStatus::Open => 0,
                    SessionStatus::Settled => 1,
                    SessionStatus::Cancelled => 2,
                    SessionStatus::Expired => 3,
                    SessionStatus::Rejected => 4,
                };
                let next_index = usize::from(target);
                if previous_index != next_index {
                    expected[previous_index] -= 1;
                    expected[next_index] += 1;
                }
                stored.status = next;
                storage::write_session(&env, &stored).unwrap();
                let actual = storage::read_session_state_counts(&env);
                prop_assert_eq!(
                    [actual.open, actual.settled, actual.cancelled, actual.expired, actual.rejected],
                    expected
                );
            }
            Ok(())
        })?;
    }
}

#[test]
fn commitment_index_is_kind_separated_deterministic_and_bounded() {
    let env = Env::default();
    let contract = env.register(UptoSessionContract, ());
    let commitment = BytesN::from_array(&env, &[42; 32]);

    env.as_contract(&contract, || {
        for byte in 0..storage::MAX_COMMITMENT_INDEX_SESSIONS {
            let id = BytesN::from_array(&env, &[byte as u8; 32]);
            storage::index_session_commitment(&env, &CommitmentKind::Resource, &commitment, &id)
                .unwrap();
        }
        let first = BytesN::from_array(&env, &[0; 32]);
        storage::index_session_commitment(&env, &CommitmentKind::Resource, &commitment, &first)
            .unwrap();
        let resource =
            storage::read_sessions_by_commitment(&env, &CommitmentKind::Resource, &commitment);
        assert_eq!(resource.len(), storage::MAX_COMMITMENT_INDEX_SESSIONS);
        assert_eq!(resource.get(0), Some(first));
        assert!(
            storage::read_sessions_by_commitment(&env, &CommitmentKind::Usage, &commitment,)
                .is_empty()
        );

        let overflow = BytesN::from_array(&env, &[99; 32]);
        assert_eq!(
            storage::index_session_commitment(
                &env,
                &CommitmentKind::Resource,
                &commitment,
                &overflow,
            ),
            Err(ContractError::CommitmentIndexFull)
        );
    });
}

#[test]
fn initialization_digest_is_deterministic_and_domain_separated() {
    let env = Env::default();
    env.ledger().set_network_id([7; 32]);
    let first_contract = env.register(UptoSessionContract, ());
    let second_contract = env.register(UptoSessionContract, ());
    let admin = Address::generate(&env);
    let asset = Address::generate(&env);
    let policies = Vec::from_array(
        &env,
        [AssetPolicy {
            asset,
            max_session_amount: 1_000,
            min_session_amount: 10,
            max_asset_exposure: 10_000,
            max_buyer_exposure: 2_000,
        }],
    );

    let first = env.as_contract(&first_contract, || {
        ids::initialization_configuration_digest(&env, &admin, &policies)
    });
    let same = env.as_contract(&first_contract, || {
        ids::initialization_configuration_digest(&env, &admin, &policies)
    });
    let other_contract = env.as_contract(&second_contract, || {
        ids::initialization_configuration_digest(&env, &admin, &policies)
    });
    assert_eq!(first, same);
    assert_ne!(first, other_contract);
    println!("initialization-digest={:02x?}", first.to_array());
}

#[test]
fn session_indexes_and_counters_ttl_lifecycle_at_threshold_boundaries() {
    let env = Env::default();
    let contract = env.register(UptoSessionContract, ());
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let asset = Address::generate(&env);
    let commitment = BytesN::from_array(&env, &[15; 32]);
    let usage_commitment = BytesN::from_array(&env, &[16; 32]);

    env.as_contract(&contract, || {
        let session_id = BytesN::from_array(&env, &[1; 32]);
        let mut sess = Session {
            id: session_id.clone(),
            buyer: buyer.clone(),
            seller: seller.clone(),
            asset: asset.clone(),
            max_amount: 100,
            escrowed_amount: 100,
            settled_amount: 0,
            expires_at_ledger: 500,
            resource_hash: commitment.clone(),
            usage_hash: None,
            status: SessionStatus::Open,
            creation_ledger: 0,
            finalized_ledger: None,
            resource_scheme_version: 1,
            usage_scheme_version: None,
        };

        // Write open session: creates and extends all session indexes and counters
        storage::increase_liability(&env, &asset, 100).unwrap();
        storage::increase_seller_exposure(&env, &seller, &asset, 100).unwrap();
        storage::write_buyer_exposure(&env, &buyer, &asset, 100);
        storage::increment_buyer_open_sessions(&env, &buyer).unwrap();
        storage::increment_buyer_total_sessions(&env, &buyer).unwrap();
        storage::increment_seller_open_sessions(&env, &seller).unwrap();
        storage::write_session(&env, &sess).unwrap();
        storage::index_session_commitment(
            &env,
            &CommitmentKind::Resource,
            &commitment,
            &session_id,
        )
        .unwrap();

        let resource_key = storage::DataKey::CommitmentIndex(ids::commitment_index_key(
            &env,
            &CommitmentKind::Resource,
            &commitment,
        ));
        let seller_state_key =
            storage::DataKey::SellerSessionStateCount(seller.clone(), SessionStatus::Open);
        let buyer_key = storage::DataKey::BuyerOpenSessions(buyer.clone());
        let buyer_total_key = storage::DataKey::BuyerTotalSessions(buyer.clone());
        let seller_key = storage::DataKey::SellerOpenSessions(seller.clone());
        let liability_key = storage::DataKey::Liability(asset.clone());
        let seller_exposure_key = storage::DataKey::SellerExposure(seller.clone(), asset.clone());
        let buyer_exposure_key = storage::DataKey::BuyerExposure(buyer.clone(), asset.clone());

        // Verify all indexes and aggregate counters start with full extension TTL
        for key in [
            &resource_key,
            &seller_state_key,
            &buyer_key,
            &buyer_total_key,
            &seller_key,
            &liability_key,
            &seller_exposure_key,
            &buyer_exposure_key,
        ] {
            assert_eq!(
                env.storage().persistent().get_ttl(key),
                storage::TTL_EXTENSION_AMOUNT
            );
        }

        // Advance ledger to 1 ledger before threshold: TTL is DEFAULT_TTL_THRESHOLD + 1
        let at_threshold = storage::TTL_EXTENSION_AMOUNT - storage::DEFAULT_TTL_THRESHOLD;
        env.ledger().set_sequence_number(at_threshold - 1);
        storage::extend_session_and_liability_ttl(&env, &sess);

        for key in [
            &resource_key,
            &seller_state_key,
            &buyer_key,
            &buyer_total_key,
            &seller_key,
            &liability_key,
            &seller_exposure_key,
            &buyer_exposure_key,
        ] {
            assert_eq!(
                env.storage().persistent().get_ttl(key),
                storage::DEFAULT_TTL_THRESHOLD + 1
            );
        }

        // Advance ledger to exact threshold: TTL reaches DEFAULT_TTL_THRESHOLD
        env.ledger().set_sequence_number(at_threshold);
        storage::extend_session_and_liability_ttl(&env, &sess);

        // All indexes and aggregate counters are extended back to full TTL_EXTENSION_AMOUNT
        for key in [
            &resource_key,
            &seller_state_key,
            &buyer_key,
            &buyer_total_key,
            &seller_key,
            &liability_key,
            &seller_exposure_key,
            &buyer_exposure_key,
        ] {
            assert_eq!(
                env.storage().persistent().get_ttl(key),
                storage::TTL_EXTENSION_AMOUNT
            );
        }

        // Terminal transition: settle the session
        sess.status = SessionStatus::Settled;
        sess.escrowed_amount = 0;
        sess.settled_amount = 100;
        sess.usage_hash = Some(usage_commitment.clone());
        sess.finalized_ledger = Some(at_threshold);
        storage::write_session(&env, &sess).unwrap();
        storage::index_session_commitment(
            &env,
            &CommitmentKind::Usage,
            &usage_commitment,
            &session_id,
        )
        .unwrap();

        // Terminal transitions preserve lookup availability
        let found_by_resource =
            storage::read_sessions_by_commitment(&env, &CommitmentKind::Resource, &commitment);
        assert_eq!(found_by_resource.len(), 1);
        assert_eq!(found_by_resource.get(0), Some(session_id.clone()));

        let found_by_usage =
            storage::read_sessions_by_commitment(&env, &CommitmentKind::Usage, &usage_commitment);
        assert_eq!(found_by_usage.len(), 1);
        assert_eq!(found_by_usage.get(0), Some(session_id));

        // State counts reflect settled status
        let counts = storage::read_session_state_counts(&env);
        assert_eq!(counts.open, 0);
        assert_eq!(counts.settled, 1);
        assert_eq!(
            storage::read_seller_session_state_count(&env, &seller, &SessionStatus::Settled),
            1
        );
    });
}

#[test]
fn session_index_consistency_audit_detects_mismatches_and_valid_state() {
    let env = Env::default();
    let contract = env.register(UptoSessionContract, ());
    let admin = Address::generate(&env);
    let seller = Address::generate(&env);
    let token_contract = env.register(test_token::TestTokenContract, ());
    let token_client = test_token::TestTokenContractClient::new(&env, &token_contract);
    token_client.mock_all_auths().initialize(&admin);

    let policies = Vec::from_array(
        &env,
        [AssetPolicy {
            asset: token_contract.clone(),
            max_session_amount: 1_000,
            min_session_amount: 10,
            max_asset_exposure: 10_000,
            max_buyer_exposure: 2_000,
        }],
    );

    let client = upto_session::UptoSessionContractClient::new(&env, &contract);
    client.mock_all_auths().initialize(&admin, &policies);

    let open_session = session(&env, 10, &seller, SessionStatus::Open);
    env.as_contract(&contract, || {
        storage::write_session(&env, &open_session).unwrap();
        let _ = storage::increment_buyer_open_sessions(&env, &open_session.buyer);
        let _ = storage::increment_seller_open_sessions(&env, &open_session.seller);
    });

    // Audit before indexing resource commitment detects mismatch
    let audit_res =
        client.audit_session_index_consistency(&Vec::from_array(&env, [open_session.id.clone()]));
    assert!(!audit_res.is_consistent);
    assert_eq!(audit_res.mismatches.len(), 1);
    assert_eq!(
        audit_res.mismatches.get(0).unwrap().category,
        upto_session::AuditIndexCategory::ResourceCommitment
    );

    // Index resource commitment
    env.as_contract(&contract, || {
        storage::index_session_commitment(
            &env,
            &CommitmentKind::Resource,
            &open_session.resource_hash,
            &open_session.id,
        )
        .unwrap();
    });

    // Audit after indexing passes
    let audit_res_ok =
        client.audit_session_index_consistency(&Vec::from_array(&env, [open_session.id.clone()]));
    assert!(audit_res_ok.is_consistent);
    assert_eq!(audit_res_ok.mismatches.len(), 0);

    // Unknown session ID returns SessionNotFound
    let unknown_id = BytesN::from_array(&env, &[99; 32]);
    let audit_unknown =
        client.audit_session_index_consistency(&Vec::from_array(&env, [unknown_id]));
    assert!(!audit_unknown.is_consistent);
    assert_eq!(
        audit_unknown.mismatches.get(0).unwrap().category,
        upto_session::AuditIndexCategory::SessionNotFound
    );
}

fn setup_token(env: &Env, admin: &Address, buyer: &Address, mint_amount: i128) -> Address {
    let token_contract = env.register(test_token::TestTokenContract, ());
    let token_client = test_token::TestTokenContractClient::new(env, &token_contract);
    token_client.mock_all_auths().initialize(admin);
    token_client.mock_all_auths().mint(buyer, &mint_amount);
    token_contract
}

fn policy_for(asset: &Address) -> AssetPolicy {
    AssetPolicy {
        asset: asset.clone(),
        max_session_amount: 1_000,
        min_session_amount: 10,
        max_asset_exposure: 100_000,
        max_buyer_exposure: 100_000,
    }
}

fn idem_key(env: &Env, index: u32) -> BytesN<32> {
    let mut raw = [0u8; 32];
    raw[..4].copy_from_slice(&index.to_be_bytes());
    raw[31] = 1;
    BytesN::from_array(env, &raw)
}

#[test]
fn commitment_lookup_pagination_respects_domain_isolation_bounds_and_replay() {
    let env = Env::default();
    env.mock_all_auths();
    let contract = env.register(UptoSessionContract, ());
    let client = upto_session::UptoSessionContractClient::new(&env, &contract);

    let shared_commitment = BytesN::from_array(&env, &[0x55; 32]);
    let unused_commitment = BytesN::from_array(&env, &[0x66; 32]);

    // Uninitialized contract fails closed.
    assert_eq!(
        client.try_get_sessions_by_commitment_page(
            &CommitmentKind::Resource,
            &shared_commitment,
            &None,
            &None,
        ),
        Err(Ok(ContractError::NotInitialized))
    );

    let admin = Address::generate(&env);
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let asset = setup_token(&env, &admin, &buyer, 50_000);
    client.initialize(&admin, &Vec::from_array(&env, [policy_for(&asset)]));

    // Empty commitment returns an empty page and rejects cursor > 0.
    let empty_page = client.get_sessions_by_commitment_page(
        &CommitmentKind::Resource,
        &unused_commitment,
        &None,
        &None,
    );
    assert_eq!(
        empty_page.response_version,
        upto_session::SESSION_ID_PAGE_RESPONSE_VERSION
    );
    assert!(empty_page.session_ids.is_empty());
    assert_eq!(empty_page.next_cursor, None);
    assert_eq!(empty_page.total_count, 0);
    assert_eq!(
        client.try_get_sessions_by_commitment_page(
            &CommitmentKind::Resource,
            &unused_commitment,
            &Some(1),
            &Some(1),
        ),
        Err(Ok(ContractError::InvalidCursor))
    );

    // Create 5 sessions sharing the same resource commitment.
    let mut created = std::vec::Vec::new();
    for i in 0..5u32 {
        let sid = client.create_session(
            &buyer,
            &seller,
            &asset,
            &100,
            &500,
            &shared_commitment,
            &idem_key(&env, i),
        );
        created.push(sid);
    }

    // Settle sessions 1 and 3 using the exact same 32-byte commitment as usage_hash.
    client.settle(&created[1], &50, &shared_commitment);
    client.settle(&created[3], &75, &shared_commitment);

    // Invalid page limits are rejected.
    assert_eq!(
        client.try_get_sessions_by_commitment_page(
            &CommitmentKind::Resource,
            &shared_commitment,
            &None,
            &Some(0),
        ),
        Err(Ok(ContractError::InvalidPageLimit))
    );
    assert_eq!(
        client.try_get_sessions_by_commitment_page(
            &CommitmentKind::Resource,
            &shared_commitment,
            &None,
            &Some(storage::MAX_COMMITMENT_PAGE_SIZE + 1),
        ),
        Err(Ok(ContractError::InvalidPageLimit))
    );

    // Walk Resource index with page size 2: [0,1], [2,3], [4].
    let p1 = client.get_sessions_by_commitment_page(
        &CommitmentKind::Resource,
        &shared_commitment,
        &None,
        &Some(2),
    );
    assert_eq!(p1.total_count, 5);
    assert_eq!(p1.next_cursor, Some(2));
    assert_eq!(p1.session_ids.len(), 2);
    assert_eq!(p1.session_ids.get(0), Some(created[0].clone()));
    assert_eq!(p1.session_ids.get(1), Some(created[1].clone()));

    let p2 = client.get_sessions_by_commitment_page(
        &CommitmentKind::Resource,
        &shared_commitment,
        &p1.next_cursor,
        &Some(2),
    );
    assert_eq!(p2.total_count, 5);
    assert_eq!(p2.next_cursor, Some(4));
    assert_eq!(p2.session_ids.len(), 2);
    assert_eq!(p2.session_ids.get(0), Some(created[2].clone()));
    assert_eq!(p2.session_ids.get(1), Some(created[3].clone()));

    // Replay cursor Some(2) produces identical results without duplicates.
    let p2_replay = client.get_sessions_by_commitment_page(
        &CommitmentKind::Resource,
        &shared_commitment,
        &Some(2),
        &Some(2),
    );
    assert_eq!(p2_replay, p2);

    // Append a 6th session before reading from cursor Some(4): continuation stays stable.
    let sixth = client.create_session(
        &buyer,
        &seller,
        &asset,
        &100,
        &500,
        &shared_commitment,
        &idem_key(&env, 99),
    );
    let p3 = client.get_sessions_by_commitment_page(
        &CommitmentKind::Resource,
        &shared_commitment,
        &p2.next_cursor,
        &Some(2),
    );
    assert_eq!(p3.total_count, 6);
    assert_eq!(p3.next_cursor, None);
    assert_eq!(p3.session_ids.len(), 2);
    assert_eq!(p3.session_ids.get(0), Some(created[4].clone()));
    assert_eq!(p3.session_ids.get(1), Some(sixth));

    // Cursor == total_count returns empty page; cursor > total_count fails with InvalidCursor.
    let at_end = client.get_sessions_by_commitment_page(
        &CommitmentKind::Resource,
        &shared_commitment,
        &Some(6),
        &Some(2),
    );
    assert!(at_end.session_ids.is_empty());
    assert_eq!(at_end.next_cursor, None);
    assert_eq!(
        client.try_get_sessions_by_commitment_page(
            &CommitmentKind::Resource,
            &shared_commitment,
            &Some(7),
            &Some(2),
        ),
        Err(Ok(ContractError::InvalidCursor))
    );

    // Usage index for the exact same commitment hash is completely isolated.
    let usage_p1 = client.get_sessions_by_commitment_page(
        &CommitmentKind::Usage,
        &shared_commitment,
        &None,
        &Some(1),
    );
    assert_eq!(usage_p1.total_count, 2);
    assert_eq!(usage_p1.next_cursor, Some(1));
    assert_eq!(usage_p1.session_ids.len(), 1);
    assert_eq!(usage_p1.session_ids.get(0), Some(created[1].clone()));

    let usage_p2 = client.get_sessions_by_commitment_page(
        &CommitmentKind::Usage,
        &shared_commitment,
        &usage_p1.next_cursor,
        &Some(1),
    );
    assert_eq!(usage_p2.total_count, 2);
    assert_eq!(usage_p2.next_cursor, None);
    assert_eq!(usage_p2.session_ids.len(), 1);
    assert_eq!(usage_p2.session_ids.get(0), Some(created[3].clone()));
}

#[test]
fn asset_session_pagination_handles_multiple_assets_interleaving_and_errors() {
    let env = Env::default();
    env.mock_all_auths();
    let contract = env.register(UptoSessionContract, ());
    let client = upto_session::UptoSessionContractClient::new(&env, &contract);

    let admin = Address::generate(&env);
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let asset_a = setup_token(&env, &admin, &buyer, 100_000);
    let asset_b = setup_token(&env, &admin, &buyer, 100_000);
    let asset_c = setup_token(&env, &admin, &buyer, 100_000);
    let unsupported_asset = Address::generate(&env);

    // Uninitialized contract fails closed.
    assert_eq!(
        client.try_get_sessions_by_asset(&asset_a, &None, &None),
        Err(Ok(ContractError::NotInitialized))
    );

    client.initialize(
        &admin,
        &Vec::from_array(
            &env,
            [
                policy_for(&asset_a),
                policy_for(&asset_b),
                policy_for(&asset_c),
            ],
        ),
    );

    // Unsupported asset fails closed.
    assert_eq!(
        client.try_get_sessions_by_asset(&unsupported_asset, &None, &None),
        Err(Ok(ContractError::UnsupportedAsset))
    );

    // Supported asset with no sessions returns an empty page.
    let empty_a = client.get_sessions_by_asset(&asset_a, &None, &None);
    assert_eq!(
        empty_a.response_version,
        upto_session::SESSION_ID_PAGE_RESPONSE_VERSION
    );
    assert!(empty_a.session_ids.is_empty());
    assert_eq!(empty_a.next_cursor, None);
    assert_eq!(empty_a.total_count, 0);

    // Interleaved session creation across three assets.
    let mut expected_a = std::vec::Vec::new();
    let mut expected_b = std::vec::Vec::new();
    let mut expected_c = std::vec::Vec::new();
    let schedule = [
        &asset_a, &asset_b, &asset_a, &asset_c, &asset_b, &asset_a, &asset_a, &asset_b, &asset_a,
        &asset_c,
    ];
    for (idx, asset) in schedule.iter().enumerate() {
        let resource = BytesN::from_array(&env, &[(idx as u8) + 1; 32]);
        let sid = client.create_session(
            &buyer,
            &seller,
            asset,
            &100,
            &500,
            &resource,
            &idem_key(&env, idx as u32 + 1),
        );
        if *asset == &asset_a {
            expected_a.push(sid);
        } else if *asset == &asset_b {
            expected_b.push(sid);
        } else {
            expected_c.push(sid);
        }
    }

    // Idempotent retry does not duplicate an entry in the per-asset index.
    let retry_sid = client.create_session(
        &buyer,
        &seller,
        &asset_a,
        &100,
        &500,
        &BytesN::from_array(&env, &[1; 32]),
        &idem_key(&env, 1),
    );
    assert_eq!(retry_sid, expected_a[0]);

    // Walk asset_a with page size 2 and verify exact interleaved creation order.
    let mut collected_a = std::vec::Vec::new();
    let mut cursor = None;
    loop {
        let page = client.get_sessions_by_asset(&asset_a, &cursor, &Some(2));
        assert_eq!(page.total_count, 5);
        assert!(page.session_ids.len() <= 2);
        for id in page.session_ids.iter() {
            collected_a.push(id);
        }
        if page.next_cursor.is_none() {
            break;
        }
        cursor = page.next_cursor;
    }
    assert_eq!(collected_a, expected_a);

    // Replay cursor Some(2) on asset_a yields identical page.
    let replay_a = client.get_sessions_by_asset(&asset_a, &Some(2), &Some(2));
    assert_eq!(replay_a.session_ids.len(), 2);
    assert_eq!(replay_a.session_ids.get(0), Some(expected_a[2].clone()));
    assert_eq!(replay_a.session_ids.get(1), Some(expected_a[3].clone()));
    assert_eq!(replay_a.next_cursor, Some(4));

    // Verify asset_b and asset_c are isolated and ordered.
    let page_b = client.get_sessions_by_asset(&asset_b, &None, &None);
    assert_eq!(page_b.total_count, 3);
    assert_eq!(page_b.next_cursor, None);
    for (i, expected) in expected_b.iter().enumerate() {
        assert_eq!(page_b.session_ids.get(i as u32), Some(expected.clone()));
    }

    let page_c = client.get_sessions_by_asset(&asset_c, &None, &None);
    assert_eq!(page_c.total_count, 2);
    assert_eq!(page_c.next_cursor, None);
    for (i, expected) in expected_c.iter().enumerate() {
        assert_eq!(page_c.session_ids.get(i as u32), Some(expected.clone()));
    }

    // Invalid limits and malformed cursors are rejected deterministically.
    assert_eq!(
        client.try_get_sessions_by_asset(&asset_a, &None, &Some(0)),
        Err(Ok(ContractError::InvalidPageLimit))
    );
    assert_eq!(
        client.try_get_sessions_by_asset(
            &asset_a,
            &None,
            &Some(storage::MAX_ASSET_SESSION_PAGE_SIZE + 1),
        ),
        Err(Ok(ContractError::InvalidPageLimit))
    );
    assert_eq!(
        client.try_get_sessions_by_asset(&asset_a, &Some(6), &Some(2)),
        Err(Ok(ContractError::InvalidCursor))
    );
    assert_eq!(
        client.try_get_sessions_by_asset(&asset_a, &Some(u32::MAX), &Some(2)),
        Err(Ok(ContractError::InvalidCursor))
    );

    // Deprecating asset_c still permits operators to read its indexed sessions.
    let reason = BytesN::from_array(&env, &[0x77; 32]);
    client.deprecate_asset(&asset_c, &reason);
    let deprecated_c = client.get_sessions_by_asset(&asset_c, &None, &None);
    assert_eq!(deprecated_c.total_count, 2);

    // Once asset_c sessions are cancelled and asset_c is removed, lookups fail with UnsupportedAsset.
    for sid in &expected_c {
        client.cancel(sid);
    }
    client.remove_asset(&asset_c, &reason);
    assert_eq!(
        client.try_get_sessions_by_asset(&asset_c, &None, &None),
        Err(Ok(ContractError::UnsupportedAsset))
    );
}

#[test]
fn asset_session_pagination_enforces_strict_maximum_page_size_across_boundaries() {
    let env = Env::default();
    env.mock_all_auths();
    let contract = env.register(UptoSessionContract, ());
    let client = upto_session::UptoSessionContractClient::new(&env, &contract);

    let admin = Address::generate(&env);
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let asset = setup_token(&env, &admin, &buyer, 100_000);
    client.initialize(&admin, &Vec::from_array(&env, [policy_for(&asset)]));

    let total = storage::MAX_ASSET_SESSION_PAGE_SIZE + 2;
    let mut created = std::vec::Vec::new();
    for idx in 0..total {
        let mut res_bytes = [0u8; 32];
        res_bytes[0] = (idx as u8) + 1;
        res_bytes[1] = 0xAA;
        let resource = BytesN::from_array(&env, &res_bytes);
        let sid = client.create_session(
            &buyer,
            &seller,
            &asset,
            &100,
            &500,
            &resource,
            &idem_key(&env, idx + 100),
        );
        created.push(sid);
    }

    // Default limit (None) caps at MAX_ASSET_SESSION_PAGE_SIZE (16).
    let first = client.get_sessions_by_asset(&asset, &None, &None);
    assert_eq!(first.total_count, total);
    assert_eq!(
        first.session_ids.len(),
        storage::MAX_ASSET_SESSION_PAGE_SIZE
    );
    assert_eq!(
        first.next_cursor,
        Some(storage::MAX_ASSET_SESSION_PAGE_SIZE)
    );

    let second = client.get_sessions_by_asset(&asset, &first.next_cursor, &None);
    assert_eq!(second.total_count, total);
    assert_eq!(second.session_ids.len(), 2);
    assert_eq!(second.next_cursor, None);
    assert_eq!(
        second.session_ids.get(0),
        Some(created[storage::MAX_ASSET_SESSION_PAGE_SIZE as usize].clone())
    );
    assert_eq!(
        second.session_ids.get(1),
        Some(created[storage::MAX_ASSET_SESSION_PAGE_SIZE as usize + 1].clone())
    );
}
