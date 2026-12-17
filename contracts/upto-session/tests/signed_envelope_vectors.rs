use serde::Deserialize;
use sha2::{Digest, Sha256};
use soroban_sdk::xdr::{
    self, Hash, HostFunction, Limits, Memo, OperationBody, Preconditions, ReadXdr, ScAddress,
    TransactionEnvelope, TransactionSignaturePayload, TransactionSignaturePayloadTaggedTransaction,
    WriteXdr,
};
use std::path::PathBuf;

const TESTNET_PASSPHRASE: &str = "Test SDF Network ; September 2015";
const PUBNET_PASSPHRASE: &str = "Public Global Stellar Network ; September 2015";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignedEnvelopeFixture {
    schema_version: u32,
    network: String,
    network_passphrase: String,
    source_spec_sha256: String,
    vectors: Vec<SignedEnvelopeVector>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignedEnvelopeVector {
    id: String,
    operation: String,
    network_passphrase: String,
    envelope_type: String,
    envelope_xdr: String,
    transaction_hash: String,
    expected: ExpectedEnvelope,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpectedEnvelope {
    source_account: String,
    sequence: String,
    fee: String,
    timebounds: ExpectedTimebounds,
    memo_type: String,
    operation_count: usize,
    host_function: ExpectedHostFunction,
    signatures: Vec<ExpectedSignature>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpectedTimebounds {
    min_time: String,
    max_time: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpectedHostFunction {
    #[serde(rename = "type")]
    kind: String,
    contract_id: String,
    function_name: String,
    arg_count: usize,
    args_xdr: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpectedSignature {
    role: String,
    public_key: String,
    hint_hex: String,
    signature_hex: String,
    signature_base64: String,
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("contracts directory")
        .parent()
        .expect("workspace root")
        .to_path_buf()
}

fn load_fixture() -> (String, SignedEnvelopeFixture) {
    let path = repo_root()
        .join("bindings")
        .join("upto-session")
        .join("test-vectors")
        .join("signed-envelopes.v1.json");
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()))
        .replace("\r\n", "\n");
    let parsed: SignedEnvelopeFixture =
        serde_json::from_str(&raw).expect("signed envelope fixture must be valid JSON");
    (raw, parsed)
}

fn contains_stellar_secret_key(text: &str) -> bool {
    let bytes = text.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'S' && i + 56 <= bytes.len() {
            let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            let next_ok = i + 56 == bytes.len() || !bytes[i + 56].is_ascii_alphanumeric();
            let all_base32 = bytes[i..i + 56]
                .iter()
                .all(|b| b.is_ascii_uppercase() || (b'2'..=b'7').contains(b));
            if prev_ok && next_ok && all_base32 {
                return true;
            }
        }
    }
    false
}

fn diff_envelope(vector: &SignedEnvelopeVector, envelope: &TransactionEnvelope) -> Vec<String> {
    let mut diffs = Vec::new();
    let v1 = match envelope {
        TransactionEnvelope::Tx(v1) => v1,
        other => {
            diffs.push(format!(
                "[{}] envelopeType: expected Tx, got {:?}",
                vector.id, other
            ));
            return diffs;
        }
    };

    let tx = &v1.tx;
    let seq = tx.seq_num.0.to_string();
    if seq != vector.expected.sequence {
        diffs.push(format!(
            "[{}] sequence: expected {}, got {}",
            vector.id, vector.expected.sequence, seq
        ));
    }

    let fee = tx.fee.to_string();
    if fee != vector.expected.fee {
        diffs.push(format!(
            "[{}] fee: expected {}, got {}",
            vector.id, vector.expected.fee, fee
        ));
    }

    match &tx.cond {
        Preconditions::Time(tb) => {
            let min_time = tb.min_time.0.to_string();
            let max_time = tb.max_time.0.to_string();
            if min_time != vector.expected.timebounds.min_time {
                diffs.push(format!(
                    "[{}] timebounds.minTime: expected {}, got {}",
                    vector.id, vector.expected.timebounds.min_time, min_time
                ));
            }
            if max_time != vector.expected.timebounds.max_time {
                diffs.push(format!(
                    "[{}] timebounds.maxTime: expected {}, got {}",
                    vector.id, vector.expected.timebounds.max_time, max_time
                ));
            }
        }
        other => diffs.push(format!(
            "[{}] timebounds: expected Preconditions::Time, got {:?}",
            vector.id, other
        )),
    }

    if !matches!(tx.memo, Memo::None) {
        diffs.push(format!(
            "[{}] memoType: expected none, got {:?}",
            vector.id, tx.memo
        ));
    }

    if tx.operations.len() != vector.expected.operation_count {
        diffs.push(format!(
            "[{}] operationCount: expected {}, got {}",
            vector.id,
            vector.expected.operation_count,
            tx.operations.len()
        ));
    }

    if let Some(op) = tx.operations.first() {
        match &op.body {
            OperationBody::InvokeHostFunction(invoke_op) => match &invoke_op.host_function {
                HostFunction::InvokeContract(args) => {
                    let fn_name = args.function_name.to_utf8_string_lossy();
                    if fn_name != vector.expected.host_function.function_name {
                        diffs.push(format!(
                            "[{}] hostFunction.functionName: expected {}, got {}",
                            vector.id, vector.expected.host_function.function_name, fn_name
                        ));
                    }
                    if args.args.len() != vector.expected.host_function.arg_count {
                        diffs.push(format!(
                            "[{}] hostFunction.argCount: expected {}, got {}",
                            vector.id,
                            vector.expected.host_function.arg_count,
                            args.args.len()
                        ));
                    }
                    for (idx, (actual_arg, expected_arg)) in args
                        .args
                        .iter()
                        .zip(vector.expected.host_function.args_xdr.iter())
                        .enumerate()
                    {
                        let encoded = actual_arg
                            .to_xdr_base64(Limits::none())
                            .expect("ScVal must encode to base64 XDR");
                        if &encoded != expected_arg {
                            diffs.push(format!(
                                "[{}] hostFunction.argsXdr[{}]: expected {}, got {}",
                                vector.id, idx, expected_arg, encoded
                            ));
                        }
                    }
                    if !matches!(args.contract_address, ScAddress::Contract(_)) {
                        diffs.push(format!(
                            "[{}] hostFunction.contractId: expected Contract ScAddress",
                            vector.id
                        ));
                    }
                }
                other => diffs.push(format!(
                    "[{}] hostFunction: expected InvokeContract, got {:?}",
                    vector.id, other
                )),
            },
            other => diffs.push(format!(
                "[{}] operation[0]: expected InvokeHostFunction, got {:?}",
                vector.id, other
            )),
        }
    }

    let network_id: [u8; 32] = Sha256::digest(vector.network_passphrase.as_bytes()).into();
    let payload = TransactionSignaturePayload {
        network_id: Hash(network_id),
        tagged_transaction: TransactionSignaturePayloadTaggedTransaction::Tx(tx.clone()),
    };
    let payload_xdr = payload
        .to_xdr(Limits::none())
        .expect("signature payload must encode");
    let tx_hash_hex = hex::encode(Sha256::digest(&payload_xdr));
    if tx_hash_hex != vector.transaction_hash {
        diffs.push(format!(
            "[{}] transactionHash: expected {}, got {}",
            vector.id, vector.transaction_hash, tx_hash_hex
        ));
    }

    if v1.signatures.len() != vector.expected.signatures.len() {
        diffs.push(format!(
            "[{}] signatures.length: expected {}, got {}",
            vector.id,
            vector.expected.signatures.len(),
            v1.signatures.len()
        ));
    }
    for (idx, (actual_sig, expected_sig)) in v1
        .signatures
        .iter()
        .zip(vector.expected.signatures.iter())
        .enumerate()
    {
        let hint_hex = hex::encode(actual_sig.hint.0);
        if hint_hex != expected_sig.hint_hex {
            diffs.push(format!(
                "[{}] signatures[{}].hintHex: expected {}, got {}",
                vector.id, idx, expected_sig.hint_hex, hint_hex
            ));
        }
        let sig_hex = hex::encode(actual_sig.signature.as_slice());
        if sig_hex != expected_sig.signature_hex {
            diffs.push(format!(
                "[{}] signatures[{}].signatureHex: expected {}, got {}",
                vector.id, idx, expected_sig.signature_hex, sig_hex
            ));
        }
    }

    diffs
}

#[test]
fn signed_envelope_vectors_contain_no_secret_keys_and_use_testnet_only() {
    let (raw, fixture) = load_fixture();
    assert!(
        !contains_stellar_secret_key(&raw),
        "signed envelope fixture must never contain a Stellar secret key"
    );
    for forbidden in [
        "\"secretKey\"",
        "\"secret_key\"",
        "\"privateKey\"",
        "\"private_key\"",
        "\"mnemonic\"",
        "\"seedPhrase\"",
    ] {
        assert!(
            !raw.contains(forbidden),
            "signed envelope fixture must not contain forbidden field {forbidden}"
        );
    }
    assert_eq!(fixture.schema_version, 1);
    assert_eq!(fixture.network, "testnet");
    assert_eq!(fixture.network_passphrase, TESTNET_PASSPHRASE);
    assert_ne!(fixture.network_passphrase, PUBNET_PASSPHRASE);

    let spec_path = repo_root()
        .join("artifacts")
        .join("spec")
        .join("upto-session.json");
    let spec_text = std::fs::read_to_string(&spec_path)
        .expect("canonical spec must exist")
        .replace("\r\n", "\n");
    let expected_spec_hash = hex::encode(Sha256::digest(spec_text.as_bytes()));
    assert_eq!(fixture.source_spec_sha256, expected_spec_hash);
}

#[test]
fn signed_envelope_vectors_decode_roundtrip_and_match_expectations_in_rust() {
    let (_raw, fixture) = load_fixture();
    assert!(
        fixture.vectors.len() >= 6,
        "expected at least 6 golden signed envelope vectors"
    );

    for vector in &fixture.vectors {
        assert_eq!(vector.network_passphrase, TESTNET_PASSPHRASE);
        assert_eq!(vector.envelope_type, "envelopeTypeTx");
        assert_eq!(
            vector.operation,
            vector.expected.host_function.function_name
        );
        assert_eq!(vector.expected.memo_type, "none");
        assert_eq!(vector.expected.host_function.kind, "invokeContract");
        assert!(vector.expected.source_account.starts_with('G'));
        assert!(vector.expected.host_function.contract_id.starts_with('C'));
        assert!(!vector.expected.signatures.is_empty());
        for sig in &vector.expected.signatures {
            assert!(!sig.role.is_empty());
            assert!(sig.public_key.starts_with('G'));
            assert!(!sig.signature_base64.is_empty());
        }

        let envelope = TransactionEnvelope::from_xdr_base64(&vector.envelope_xdr, Limits::none())
            .unwrap_or_else(|err| panic!("vector {} failed to decode XDR: {err}", vector.id));
        let roundtrip = envelope
            .to_xdr_base64(Limits::none())
            .expect("envelope must re-encode to base64 XDR");
        assert_eq!(
            roundtrip, vector.envelope_xdr,
            "vector {} XDR roundtrip must be byte-identical",
            vector.id
        );

        let diffs = diff_envelope(vector, &envelope);
        assert!(
            diffs.is_empty(),
            "vector {} had unexpected Rust XDR compatibility diffs:\n{}",
            vector.id,
            diffs.join("\n")
        );
    }
}

#[test]
fn mutated_envelope_produces_focused_rust_compatibility_diff() {
    let (_raw, fixture) = load_fixture();
    let vector = &fixture.vectors[0];
    let mut envelope = TransactionEnvelope::from_xdr_base64(&vector.envelope_xdr, Limits::none())
        .expect("baseline vector must decode");

    if let TransactionEnvelope::Tx(ref mut v1) = envelope {
        v1.tx.seq_num = xdr::SequenceNumber(v1.tx.seq_num.0 + 1);
        if let Preconditions::Time(ref mut tb) = v1.tx.cond {
            tb.max_time = xdr::TimePoint(tb.max_time.0 + 30);
        }
    }

    let diffs = diff_envelope(vector, &envelope);
    assert!(diffs.iter().any(|d| d.contains("sequence:")));
    assert!(diffs.iter().any(|d| d.contains("timebounds.maxTime:")));
    assert!(diffs.iter().any(|d| d.contains("transactionHash:")));
    assert!(!diffs.iter().any(|d| d.contains("timebounds.minTime:")));
    assert!(!diffs.iter().any(|d| d.contains("fee:")));
}
