import assert from "node:assert/strict";
import test from "node:test";

// Compatibility tests for optional (`Option<T>`) fields in the generated
// upto-session TypeScript binding. Offline: no RPC calls, only the generated
// ContractSpec codec, so the same checks apply in Node and in browser bundles.
//
// Documented behavior pinned here:
//   - `null`, `undefined` and an omitted key all encode to the same `void`
//     ScVal and decode back to `null`.
//   - A present value must satisfy its inner type; out-of-range integers,
//     wrong-length byte arrays and wrong-typed values throw while encoding, so
//     nothing malformed reaches transaction construction.
//   - A missing required field throws; an unknown extra field is ignored by the
//     codec and never reaches the wire.

const bindings = await import("../bindings/upto-session/dist/index.js");

const contractId = bindings.StrKey.encodeContract(Buffer.alloc(32));
const client = new bindings.Client({
  contractId,
  networkPassphrase: bindings.Networks.TESTNET,
  rpcUrl: "http://127.0.0.1:8000",
  allowHttp: true,
});
const spec = client.spec;

const udt = (name) => ({ type: "scSpecTypeUdt", value: { name } });
const bytes32 = (fill) => new Uint8Array(32).fill(fill);
const buyer = bindings.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3));
const seller = bindings.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 4));

const I128_MAX = 2n ** 127n - 1n;
const I128_MIN = -(2n ** 127n);
const U32_MAX = 4294967295;

// Optional struct fields that integrators depend on, with their inner types.
// Removing one or changing its inner type is a binding compatibility break.
const PINNED_OPTIONAL_FIELDS = {
  "Session.finalized_ledger": "u32",
  "Session.usage_hash": "bytes_n:32",
  "Session.usage_scheme_version": "u32",
  "AssetPolicyResponse.max_session_amount": "i128",
  "AssetSolvencySnapshot.token_balance": "i128",
  "SessionRecoverability.asset": "address",
  "SessionRecoverability.recipient": "address",
};

function optionalFieldInventory() {
  const found = {};
  for (const entry of spec.entries) {
    if (entry.type !== "scSpecEntryUdtStructV0") continue;
    for (const field of entry.udtStructV0.fields) {
      if (field.type.type !== "scSpecTypeOption") continue;
      const inner = field.type.value.valueType;
      const label =
        inner.type === "scSpecTypeBytesN"
          ? `bytes_n:${inner.value.n}`
          : inner.type.replace("scSpecType", "").toLowerCase();
      found[`${entry.udtStructV0.name}.${field.name}`] = label;
    }
  }
  return found;
}

const sessionBase = () => ({
  id: bytes32(1),
  asset: contractId,
  buyer,
  seller,
  creation_ledger: 100,
  escrowed_amount: 10n,
  max_amount: 10n,
  expires_at_ledger: 200,
  resource_hash: bytes32(5),
  resource_scheme_version: 1,
  settled_amount: 0n,
  status: { tag: "Open" },
});
const OPTIONAL_SESSION_ABSENT = { finalized_ledger: null, usage_hash: null, usage_scheme_version: null };

const encode = (value, name) => spec.nativeToScVal(value, udt(name));
const decode = (scVal, name) => spec.scValToNative(scVal, udt(name));
const xdrOf = (scVal) => scVal.toXDR("base64");

test("pinned optional fields are still exposed with the same inner types", () => {
  const inventory = optionalFieldInventory();
  for (const [field, innerType] of Object.entries(PINNED_OPTIONAL_FIELDS)) {
    assert.equal(inventory[field], innerType, `optional field ${field} changed or disappeared`);
  }
});

test("null, undefined and omitted optional fields encode identically and decode to null", () => {
  const asNull = encode({ ...sessionBase(), ...OPTIONAL_SESSION_ABSENT }, "Session");
  const asUndefined = encode(
    { ...sessionBase(), finalized_ledger: undefined, usage_hash: undefined, usage_scheme_version: undefined },
    "Session",
  );
  const omitted = encode(sessionBase(), "Session");

  assert.equal(xdrOf(asUndefined), xdrOf(asNull));
  assert.equal(xdrOf(omitted), xdrOf(asNull));
  for (const scVal of [asNull, asUndefined, omitted]) {
    const decoded = decode(scVal, "Session");
    assert.equal(decoded.finalized_ledger, null);
    assert.equal(decoded.usage_hash, null);
    assert.equal(decoded.usage_scheme_version, null);
  }
});

test("present optional values round-trip at integer and byte boundaries", () => {
  for (const finalized of [0, 1, U32_MAX]) {
    for (const scheme of [0, U32_MAX]) {
      const input = {
        ...sessionBase(),
        finalized_ledger: finalized,
        usage_hash: bytes32(9),
        usage_scheme_version: scheme,
      };
      const decoded = decode(encode(input, "Session"), "Session");
      assert.equal(decoded.finalized_ledger, finalized);
      assert.equal(decoded.usage_scheme_version, scheme);
      assert.deepEqual(new Uint8Array(decoded.usage_hash), bytes32(9));
    }
  }
});

test("optional i128 fields round-trip at and beyond the safe-integer boundary", () => {
  const response = {
    accepts_new_sessions: true,
    asset: contractId,
    lifecycle: { tag: "Active" },
    response_version: 1,
  };
  for (const amount of [0n, 1n, 9007199254740993n, I128_MAX, I128_MIN, -1n]) {
    const decoded = decode(encode({ ...response, max_session_amount: amount }, "AssetPolicyResponse"), "AssetPolicyResponse");
    assert.equal(decoded.max_session_amount, amount);
  }
  assert.equal(decode(encode({ ...response, max_session_amount: null }, "AssetPolicyResponse"), "AssetPolicyResponse").max_session_amount, null);

  const snapshot = {
    asset: contractId,
    asset_status: { tag: "Active" },
    deficit: 0n,
    liability: 5n,
    response_version: 1,
    status: { tag: "Collateralized" },
    surplus: 0n,
  };
  assert.equal(decode(encode({ ...snapshot, token_balance: null }, "AssetSolvencySnapshot"), "AssetSolvencySnapshot").token_balance, null);
  assert.equal(decode(encode({ ...snapshot, token_balance: 0n }, "AssetSolvencySnapshot"), "AssetSolvencySnapshot").token_balance, 0n);
});

test("optional address fields distinguish absent from present", () => {
  const base = {
    current_ledger: 1,
    expires_at_ledger: 2,
    refundable_amount: 0n,
    response_version: 1,
    status: { tag: "NotFound" },
  };
  const absent = decode(encode({ ...base, asset: null, recipient: null }, "SessionRecoverability"), "SessionRecoverability");
  assert.equal(absent.asset, null);
  assert.equal(absent.recipient, null);

  const present = decode(encode({ ...base, asset: contractId, recipient: buyer }, "SessionRecoverability"), "SessionRecoverability");
  assert.equal(present.asset, contractId);
  assert.equal(present.recipient, buyer);

  const mixed = decode(encode({ ...base, asset: contractId }, "SessionRecoverability"), "SessionRecoverability");
  assert.equal(mixed.asset, contractId);
  assert.equal(mixed.recipient, null);
});

test("malformed optional values are rejected while encoding, before any submission", () => {
  const session = (extra) => encode({ ...sessionBase(), ...extra }, "Session");
  assert.throws(() => session({ finalized_ledger: U32_MAX + 1 }), /out of range/);
  assert.throws(() => session({ finalized_ledger: -1 }), /out of range/);
  assert.throws(() => session({ usage_scheme_version: U32_MAX + 1 }), /out of range/);
  assert.throws(() => session({ finalized_ledger: "7" }), TypeError);
  assert.throws(() => session({ usage_hash: new Uint8Array(31) }), /expected 32 bytes/);
  assert.throws(() => session({ usage_hash: new Uint8Array(33) }), /expected 32 bytes/);
  assert.throws(() => session({ usage_hash: new Uint8Array(0) }), /expected 32 bytes/);

  const response = { accepts_new_sessions: true, asset: contractId, lifecycle: { tag: "Active" }, response_version: 1 };
  assert.throws(() => encode({ ...response, max_session_amount: I128_MAX + 1n }, "AssetPolicyResponse"), /out of range/);
  assert.throws(() => encode({ ...response, max_session_amount: I128_MIN - 1n }, "AssetPolicyResponse"), /out of range/);
});

test("required fields are never silently defaulted and unknown fields never reach the wire", () => {
  const { id: _id, ...withoutRequired } = sessionBase();
  assert.throws(() => encode(withoutRequired, "Session"));
  assert.throws(() => encode({ ...sessionBase(), settled_amount: undefined }, "Session"));

  const clean = encode(sessionBase(), "Session");
  const withUnknown = encode({ ...sessionBase(), not_in_spec: 1 }, "Session");
  assert.equal(xdrOf(withUnknown), xdrOf(clean));
});

test("an optional return value decodes through the generated client result codec", () => {
  const okType = spec.getFunc("get_session").outputs[0].value.okType;
  const absent = spec.nativeToScVal({ ...sessionBase(), ...OPTIONAL_SESSION_ABSENT }, okType);
  const decodedAbsent = spec.scValToNative(absent, okType);
  assert.equal(decodedAbsent.finalized_ledger, null);

  const settled = spec.nativeToScVal(
    { ...sessionBase(), status: { tag: "Settled" }, finalized_ledger: 150, usage_hash: bytes32(8), usage_scheme_version: 1 },
    okType,
  );
  const decodedSettled = spec.scValToNative(settled, okType);
  assert.equal(decodedSettled.finalized_ledger, 150);
  assert.deepEqual(decodedSettled.status, { tag: "Settled" });
});
