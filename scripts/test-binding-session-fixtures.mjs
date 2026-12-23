// Frozen decoding fixture tests for session indexes, cursor pages, aggregate
// counts, and terminal evidence variants. Offline: uses synthetic addresses,
// synthetic digests, and the committed contract specs.
//
// Run after building the binding:
//   npm --prefix bindings/upto-session run build
//   node --test scripts/test-binding-session-fixtures.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertSessionIndexTerminalEvidenceFixturesMatchSpec,
  diffSessionIndexTerminalEvidenceFixtures,
} from "./lib/binding-session-fixtures.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = join(
  repoRoot,
  "artifacts",
  "interface",
  "session-index-terminal-evidence-fixtures.json",
);
const uptoSpecPath = join(repoRoot, "artifacts", "spec", "upto-session.json");
const policySpecPath = join(repoRoot, "artifacts", "spec", "policy-wallet-example.json");

const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const uptoSpecText = readFileSync(uptoSpecPath, "utf8");
const policySpecText = readFileSync(policySpecPath, "utf8");
const bindings = await import("../bindings/upto-session/dist/index.js");

const client = new bindings.Client({
  contractId: fixture.syntheticActors.contract,
  networkPassphrase: bindings.Networks.TESTNET,
  rpcUrl: "http://127.0.0.1:8000",
  allowHttp: true,
});

function hexToBytes(hex) {
  return new Uint8Array(Buffer.from(hex, "hex"));
}

test("frozen fixture matches committed upto-session and policy-wallet-example specs", () => {
  assert.doesNotThrow(() =>
    assertSessionIndexTerminalEvidenceFixturesMatchSpec(fixturePath, uptoSpecPath, policySpecPath),
  );
});

test("cursor page fixtures cover empty, intermediate, and terminal pages for PolicyPage and SellerAllowlistPage", () => {
  const pages = fixture.fixtures.cursorPages;
  const policyPages = pages.filter((p) => p.type === "PolicyPage");
  const sellerPages = pages.filter((p) => p.type === "SellerAllowlistPage");

  assert.ok(policyPages.some((p) => p.response.policy_ids.length === 0 && p.response.next_cursor === null));
  assert.ok(policyPages.some((p) => p.response.next_cursor !== null));
  assert.ok(policyPages.some((p) => p.response.policy_ids.length > 0 && p.response.next_cursor === null));
  assert.ok(sellerPages.some((p) => p.response.next_cursor !== null));
  assert.ok(sellerPages.some((p) => p.response.next_cursor === null));

  // Verify every PolicyPage and SellerAllowlistPage fixture matches the frozen spec fields.
  const policySchemaFields = new Set(
    fixture.specSchemas.policyCursorPages.structs.PolicyPage.fields.map((f) => f.name),
  );
  const sellerSchemaFields = new Set(
    fixture.specSchemas.policyCursorPages.structs.SellerAllowlistPage.fields.map((f) => f.name),
  );
  for (const page of policyPages) {
    assert.deepStrictEqual(new Set(Object.keys(page.response)), policySchemaFields);
  }
  for (const page of sellerPages) {
    assert.deepStrictEqual(new Set(Object.keys(page.response)), sellerSchemaFields);
  }
});

test("commitment index lookup fixtures round-trip every CommitmentKind variant through Client.spec", () => {
  const fnSpec = client.spec.getFunc("get_sessions_by_commitment");
  const seenKinds = new Set();

  for (const vector of fixture.fixtures.commitmentIndexLookups) {
    seenKinds.add(vector.request.kind);
    const [kindScVal, commitmentScVal] = client.spec.funcArgsToScVals("get_sessions_by_commitment", {
      kind: { tag: vector.request.kind },
      commitment: hexToBytes(vector.request.commitmentHex),
    });
    assert.deepStrictEqual(client.spec.scValToNative(kindScVal, fnSpec.inputs[0].type), {
      tag: vector.request.kind,
    });
    assert.deepStrictEqual(
      client.spec.scValToNative(commitmentScVal, fnSpec.inputs[1].type),
      hexToBytes(vector.request.commitmentHex),
    );

    const expectedIds = vector.response.map(hexToBytes);
    const encoded = client.spec.nativeToScVal(expectedIds, fnSpec.outputs[0].value.okType);
    assert.deepStrictEqual(
      client.spec.funcResToNative("get_sessions_by_commitment", encoded).unwrap(),
      expectedIds,
    );
  }

  assert.deepStrictEqual([...seenKinds].sort(), ["Resource", "Usage"]);
});

test("session batch fixtures cover Found and NotFound and preserve i128 precision above MAX_SAFE_INTEGER", () => {
  const fnSpec = client.spec.getFunc("get_session_batch");
  const seenTags = new Set();

  for (const vector of fixture.fixtures.sessionBatches) {
    const expected = vector.response.map((entry) => {
      seenTags.add(entry.status.tag);
      if (entry.status.tag === "NotFound") {
        return { session_id: hexToBytes(entry.session_id), status: { tag: "NotFound" } };
      }
      const s = entry.status.session;
      return {
        session_id: hexToBytes(entry.session_id),
        status: {
          tag: "Found",
          values: [
            {
              id: hexToBytes(s.id),
              buyer: s.buyer,
              seller: s.seller,
              asset: s.asset,
              max_amount: BigInt(s.max_amount),
              escrowed_amount: BigInt(s.escrowed_amount),
              settled_amount: BigInt(s.settled_amount),
              expires_at_ledger: s.expires_at_ledger,
              resource_hash: hexToBytes(s.resource_hash),
              usage_hash: s.usage_hash ? hexToBytes(s.usage_hash) : null,
              status: { tag: s.status },
              creation_ledger: s.creation_ledger,
              finalized_ledger: s.finalized_ledger,
              resource_scheme_version: s.resource_scheme_version,
              usage_scheme_version: s.usage_scheme_version,
            },
          ],
        },
      };
    });

    const encoded = client.spec.nativeToScVal(expected, fnSpec.outputs[0].value.okType);
    const decoded = client.spec.funcResToNative("get_session_batch", encoded).unwrap();
    assert.deepStrictEqual(decoded, expected);

    // Explicitly verify large i128 values did not lose precision to IEEE-754 double.
    const openSession = decoded[0].status.values[0];
    const settledSession = decoded[2].status.values[0];
    assert.strictEqual(openSession.max_amount, 9007199254740993n);
    assert.notStrictEqual(openSession.max_amount, BigInt(Number(openSession.max_amount)));
    assert.strictEqual(settledSession.max_amount, 170141183460469231731687303715884105727n);
    assert.strictEqual(settledSession.settled_amount, 9007199254740995n);
  }

  assert.deepStrictEqual([...seenTags].sort(), ["Found", "NotFound"]);
});

test("batch recovery fixtures cover every BatchRecoveryStatus variant and large i128 refunds", () => {
  for (const method of ["recover_expired_batch", "preview_recover_expired_batch"]) {
    const fnSpec = client.spec.getFunc(method);
    const seen = new Set();
    for (const vector of fixture.fixtures.batchRecoveryPages) {
      const expected = vector.response.map((entry) => {
        seen.add(entry.status);
        return {
          session_id: hexToBytes(entry.session_id),
          status: { tag: entry.status },
          refunded_amount: BigInt(entry.refunded_amount),
        };
      });
      const encoded = client.spec.nativeToScVal(expected, fnSpec.outputs[0].value.okType);
      const decoded = client.spec.funcResToNative(method, encoded).unwrap();
      assert.deepStrictEqual(decoded, expected);
      assert.strictEqual(decoded[0].refunded_amount, 9007199254740993n);
      assert.strictEqual(decoded[8].refunded_amount, 170141183460469231731687303715884105727n);
    }
    assert.strictEqual(seen.size, 9);
  }
});

test("index consistency audit fixtures cover consistent and all 6 AuditIndexCategory variants", () => {
  const fnSpec = client.spec.getFunc("audit_session_index_consistency");
  const seenCategories = new Set();

  for (const vector of fixture.fixtures.indexConsistencyAudits) {
    const expected = {
      audited_count: vector.response.audited_count,
      mismatches: vector.response.mismatches.map((m) => {
        seenCategories.add(m.category);
        return {
          session_id: hexToBytes(m.session_id),
          category: { tag: m.category },
        };
      }),
      is_consistent: vector.response.is_consistent,
    };
    const encoded = client.spec.nativeToScVal(expected, fnSpec.outputs[0].value.okType);
    const decoded = client.spec.funcResToNative("audit_session_index_consistency", encoded).unwrap();
    assert.deepStrictEqual(decoded, expected);
  }

  assert.deepStrictEqual(
    [...seenCategories].sort(),
    [
      "BuyerOpenSessions",
      "ResourceCommitment",
      "SellerOpenSessions",
      "SellerStateCount",
      "SessionNotFound",
      "UsageCommitment",
    ],
  );
});

test("aggregate count fixtures preserve u64 precision above MAX_SAFE_INTEGER and u64::MAX", () => {
  for (const vector of fixture.fixtures.aggregateCounts.sessionStateCounts) {
    const fnSpec = client.spec.getFunc(vector.method);
    const expected = {
      response_version: vector.response.response_version,
      open: BigInt(vector.response.open),
      settled: BigInt(vector.response.settled),
      cancelled: BigInt(vector.response.cancelled),
      expired: BigInt(vector.response.expired),
      rejected: BigInt(vector.response.rejected),
    };
    const encoded = client.spec.nativeToScVal(expected, fnSpec.outputs[0].value.okType);
    const decoded = client.spec.funcResToNative(vector.method, encoded).unwrap();
    assert.deepStrictEqual(decoded, expected);

    if (vector.name === "global_counts_above_max_safe_integer_and_u64_max") {
      assert.strictEqual(decoded.open, 9007199254740993n);
      assert.notStrictEqual(decoded.open, BigInt(Number(decoded.open)));
      assert.strictEqual(decoded.settled, 9007199254740995n);
      assert.strictEqual(decoded.cancelled, 18446744073709551615n);
      assert.strictEqual(decoded.expired, 18446744073709551614n);
    }
  }

  const buyerFnSpec = client.spec.getFunc("get_buyer_session_count");
  for (const vector of fixture.fixtures.aggregateCounts.buyerSessionCounts) {
    const encoded = client.spec.nativeToScVal(vector.response, buyerFnSpec.outputs[0].value.okType);
    const decoded = client.spec.funcResToNative("get_buyer_session_count", encoded).unwrap();
    assert.deepStrictEqual(decoded, vector.response);
  }
});

test("terminal evidence fixtures cover Nonterminal and every terminal SessionStatus variant", () => {
  const fnSpec = client.spec.getFunc("get_terminal_evidence");
  const seenTags = new Set();
  const seenStatuses = new Set();

  for (const vector of fixture.fixtures.terminalEvidence) {
    seenTags.add(vector.response.tag);
    const expected =
      vector.response.tag === "Nonterminal"
        ? { tag: "Nonterminal" }
        : (() => {
            seenStatuses.add(vector.response.value.status);
            return {
              tag: "Terminal",
              values: [
                {
                  evidence_version: vector.response.value.evidence_version,
                  status: { tag: vector.response.value.status },
                  finalized_ledger: vector.response.value.finalized_ledger,
                  usage_hash: vector.response.value.usage_hash
                    ? hexToBytes(vector.response.value.usage_hash)
                    : null,
                  digest: hexToBytes(vector.response.value.digest),
                },
              ],
            };
          })();

    const encoded = client.spec.nativeToScVal(expected, fnSpec.outputs[0].value.okType);
    const decoded = client.spec.funcResToNative("get_terminal_evidence", encoded).unwrap();
    assert.deepStrictEqual(decoded, expected);
  }

  assert.deepStrictEqual([...seenTags].sort(), ["Nonterminal", "Terminal"]);
  assert.deepStrictEqual([...seenStatuses].sort(), ["Cancelled", "Expired", "Rejected", "Settled"]);
});

test("spec drift causes focused fixture failures", () => {
  // 1. Adding an uncovered variant to TerminalEvidence
  const driftedUnionSpec = JSON.parse(uptoSpecText);
  const terminalUnion = driftedUnionSpec.find(
    (entry) => entry.udt_union_v0?.name === "TerminalEvidence",
  );
  terminalUnion.udt_union_v0.cases.push({ void_v0: { doc: "", name: "Disputed" } });
  const unionProblems = diffSessionIndexTerminalEvidenceFixtures(
    fixture,
    `${JSON.stringify(driftedUnionSpec, null, 2)}\n`,
    policySpecText,
  );
  assert.ok(
    unionProblems.some((msg) => msg.includes('union "TerminalEvidence" variants drifted')),
    `expected TerminalEvidence union drift message, got: ${unionProblems.join("; ")}`,
  );
  assert.ok(
    unionProblems.some((msg) => msg.includes('TerminalEvidence variant "Disputed" has no frozen fixture')),
    `expected uncovered variant message, got: ${unionProblems.join("; ")}`,
  );

  // 2. Narrowing a u64 field in SessionStateCounts to u32
  const driftedCountsSpec = JSON.parse(uptoSpecText);
  const countsStruct = driftedCountsSpec.find(
    (entry) => entry.udt_struct_v0?.name === "SessionStateCounts",
  );
  countsStruct.udt_struct_v0.fields.find((f) => f.name === "open").type = "u32";
  const countsProblems = diffSessionIndexTerminalEvidenceFixtures(
    fixture,
    `${JSON.stringify(driftedCountsSpec, null, 2)}\n`,
    policySpecText,
  );
  assert.ok(
    countsProblems.some((msg) => msg.includes('struct "SessionStateCounts" fields drifted')),
    `expected SessionStateCounts struct drift message, got: ${countsProblems.join("; ")}`,
  );

  // 3. Removing a required query method
  const driftedFnSpec = JSON.parse(uptoSpecText).filter(
    (entry) => entry.function_v0?.name !== "get_terminal_evidence",
  );
  const fnProblems = diffSessionIndexTerminalEvidenceFixtures(
    fixture,
    `${JSON.stringify(driftedFnSpec, null, 2)}\n`,
    policySpecText,
  );
  assert.ok(
    fnProblems.some((msg) => msg.includes('function "get_terminal_evidence" is missing')),
    `expected missing function message, got: ${fnProblems.join("; ")}`,
  );

  // 4. Drifting a cursor page struct field in policy-wallet-example spec
  const driftedPolicySpec = JSON.parse(policySpecText);
  const policyPage = driftedPolicySpec.find(
    (entry) => entry.udt_struct_v0?.name === "PolicyPage",
  );
  policyPage.udt_struct_v0.fields.find((f) => f.name === "next_cursor").name = "cursor_token";
  const policyProblems = diffSessionIndexTerminalEvidenceFixtures(
    fixture,
    uptoSpecText,
    `${JSON.stringify(driftedPolicySpec, null, 2)}\n`,
  );
  assert.ok(
    policyProblems.some((msg) => msg.includes('policy-wallet-example struct "PolicyPage" fields drifted')),
    `expected PolicyPage drift message, got: ${policyProblems.join("; ")}`,
  );
});
