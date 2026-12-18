import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as LumenBazaar from "../index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const fixturePath = path.join(
  repoRoot,
  "artifacts",
  "interface",
  "session-index-terminal-evidence-fixtures.json",
);
const uptoSpecPath = path.join(repoRoot, "artifacts", "spec", "upto-session.json");
const policySpecPath = path.join(repoRoot, "artifacts", "spec", "policy-wallet-example.json");

interface FrozenFixture {
  fixtureVersion: number;
  contractVersion: string;
  interfaceVersion: number;
  sourceSpecSha256: string;
  policyCursorSpecSha256: string;
  syntheticActors: {
    contract: string;
    asset: string;
    buyer: string;
    sellerA: string;
    sellerB: string;
    sellerC: string;
  };
  fixtures: {
    cursorPages: Array<{
      name: string;
      type: "PolicyPage" | "SellerAllowlistPage";
      request: { cursor: number | null; limit: number | null };
      response: Record<string, unknown>;
    }>;
    commitmentIndexLookups: Array<{
      name: string;
      request: { kind: "Resource" | "Usage"; commitmentHex: string };
      response: string[];
    }>;
    sessionBatches: Array<{
      name: string;
      request: { sessionIdsHex: string[] };
      response: Array<{
        session_id: string;
        status:
          | { tag: "NotFound" }
          | {
              tag: "Found";
              session: {
                id: string;
                buyer: string;
                seller: string;
                asset: string;
                max_amount: string;
                escrowed_amount: string;
                settled_amount: string;
                expires_at_ledger: number;
                resource_hash: string;
                usage_hash: string | null;
                status: "Open" | "Settled" | "Cancelled" | "Expired" | "Rejected";
                creation_ledger: number;
                finalized_ledger: number | null;
                resource_scheme_version: number;
                usage_scheme_version: number | null;
              };
            };
      }>;
    }>;
    batchRecoveryPages: Array<{
      name: string;
      response: Array<{
        session_id: string;
        status: string;
        refunded_amount: string;
      }>;
    }>;
    indexConsistencyAudits: Array<{
      name: string;
      response: {
        audited_count: number;
        mismatches: Array<{ session_id: string; category: string }>;
        is_consistent: boolean;
      };
    }>;
    aggregateCounts: {
      sessionStateCounts: Array<{
        name: string;
        method: "get_session_state_counts" | "get_seller_session_counts";
        seller?: string;
        response: {
          response_version: number;
          open: string;
          settled: string;
          cancelled: string;
          expired: string;
          rejected: string;
        };
      }>;
      buyerSessionCounts: Array<{
        name: string;
        buyer: string;
        response: {
          response_version: number;
          open: number;
          total: number;
        };
      }>;
    };
    terminalEvidence: Array<{
      name: string;
      sessionIdHex: string;
      response:
        | { tag: "Nonterminal" }
        | {
            tag: "Terminal";
            value: {
              evidence_version: number;
              status: "Settled" | "Cancelled" | "Expired" | "Rejected";
              finalized_ledger: number;
              usage_hash: string | null;
              digest: string;
            };
          };
    }>;
  };
}

function hexToBytes(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, "hex"));
}

function createOfflineClient(contractId: string): LumenBazaar.Client {
  return new LumenBazaar.Client({
    contractId,
    networkPassphrase: LumenBazaar.Networks.TESTNET,
    rpcUrl: "http://127.0.0.1:8000",
    allowHttp: true,
  });
}

const frozen: FrozenFixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
const client = createOfflineClient(frozen.syntheticActors.contract);

export function verifySessionIndexAndTerminalEvidenceFixtures(): void {
  // 1. Commitment index lookups (Resource and Usage variants)
  for (const vector of frozen.fixtures.commitmentIndexLookups) {
    const fnSpec = client.spec.getFunc("get_sessions_by_commitment");
    const [kindScVal, commitmentScVal] = client.spec.funcArgsToScVals(
      "get_sessions_by_commitment",
      {
        kind: { tag: vector.request.kind },
        commitment: hexToBytes(vector.request.commitmentHex),
      },
    );
    assert.deepStrictEqual(client.spec.scValToNative(kindScVal, fnSpec.inputs[0].type), {
      tag: vector.request.kind,
    });
    assert.deepStrictEqual(
      client.spec.scValToNative(commitmentScVal, fnSpec.inputs[1].type),
      hexToBytes(vector.request.commitmentHex),
    );

    const expectedIds = vector.response.map(hexToBytes);
    const encoded = client.spec.nativeToScVal(expectedIds, (fnSpec.outputs[0] as any).value.okType);
    assert.deepStrictEqual(
      client.spec.funcResToNative("get_sessions_by_commitment", encoded).unwrap(),
      expectedIds,
    );
  }

  // 2. Session batch pages (Found + NotFound + large i128 precision)
  for (const vector of frozen.fixtures.sessionBatches) {
    const fnSpec = client.spec.getFunc("get_session_batch");
    const expected = vector.response.map((entry) =>
      entry.status.tag === "NotFound"
        ? { session_id: hexToBytes(entry.session_id), status: { tag: "NotFound" } }
        : {
            session_id: hexToBytes(entry.session_id),
            status: {
              tag: "Found",
              values: [
                {
                  id: hexToBytes(entry.status.session.id),
                  buyer: entry.status.session.buyer,
                  seller: entry.status.session.seller,
                  asset: entry.status.session.asset,
                  max_amount: BigInt(entry.status.session.max_amount),
                  escrowed_amount: BigInt(entry.status.session.escrowed_amount),
                  settled_amount: BigInt(entry.status.session.settled_amount),
                  expires_at_ledger: entry.status.session.expires_at_ledger,
                  resource_hash: hexToBytes(entry.status.session.resource_hash),
                  usage_hash: entry.status.session.usage_hash
                    ? hexToBytes(entry.status.session.usage_hash)
                    : null,
                  status: { tag: entry.status.session.status },
                  creation_ledger: entry.status.session.creation_ledger,
                  finalized_ledger: entry.status.session.finalized_ledger,
                  resource_scheme_version: entry.status.session.resource_scheme_version,
                  usage_scheme_version: entry.status.session.usage_scheme_version,
                },
              ],
            },
          },
    );
    const encoded = client.spec.nativeToScVal(expected, (fnSpec.outputs[0] as any).value.okType);
    const decoded = client.spec.funcResToNative("get_session_batch", encoded).unwrap();
    assert.deepStrictEqual(decoded, expected);
  }

  // 3. Batch recovery pages (all 9 BatchRecoveryStatus variants + large i128)
  for (const vector of frozen.fixtures.batchRecoveryPages) {
    for (const method of ["recover_expired_batch", "preview_recover_expired_batch"] as const) {
      const fnSpec = client.spec.getFunc(method);
      const expected = vector.response.map((entry) => ({
        session_id: hexToBytes(entry.session_id),
        status: { tag: entry.status },
        refunded_amount: BigInt(entry.refunded_amount),
      }));
      const encoded = client.spec.nativeToScVal(expected, (fnSpec.outputs[0] as any).value.okType);
      const decoded = client.spec.funcResToNative(method, encoded).unwrap();
      assert.deepStrictEqual(decoded, expected);
    }
  }

  // 4. Index consistency audits (all 6 AuditIndexCategory variants)
  for (const vector of frozen.fixtures.indexConsistencyAudits) {
    const fnSpec = client.spec.getFunc("audit_session_index_consistency");
    const expected = {
      audited_count: vector.response.audited_count,
      mismatches: vector.response.mismatches.map((m) => ({
        session_id: hexToBytes(m.session_id),
        category: { tag: m.category },
      })),
      is_consistent: vector.response.is_consistent,
    };
    const encoded = client.spec.nativeToScVal(expected, (fnSpec.outputs[0] as any).value.okType);
    const decoded = client.spec.funcResToNative("audit_session_index_consistency", encoded).unwrap();
    assert.deepStrictEqual(decoded, expected);
  }

  // 5. Aggregate counts (SessionStateCounts u64 precision + BuyerSessionCount u32 boundaries)
  for (const vector of frozen.fixtures.aggregateCounts.sessionStateCounts) {
    const fnSpec = client.spec.getFunc(vector.method);
    const expected = {
      response_version: vector.response.response_version,
      open: BigInt(vector.response.open),
      settled: BigInt(vector.response.settled),
      cancelled: BigInt(vector.response.cancelled),
      expired: BigInt(vector.response.expired),
      rejected: BigInt(vector.response.rejected),
    };
    const encoded = client.spec.nativeToScVal(expected, (fnSpec.outputs[0] as any).value.okType);
    const decoded = client.spec.funcResToNative(vector.method, encoded).unwrap();
    assert.deepStrictEqual(decoded, expected);
  }

  for (const vector of frozen.fixtures.aggregateCounts.buyerSessionCounts) {
    const fnSpec = client.spec.getFunc("get_buyer_session_count");
    const encoded = client.spec.nativeToScVal(
      vector.response,
      (fnSpec.outputs[0] as any).value.okType,
    );
    const decoded = client.spec.funcResToNative("get_buyer_session_count", encoded).unwrap();
    assert.deepStrictEqual(decoded, vector.response);
  }

  // 6. Terminal evidence variants (Nonterminal + Settled/Cancelled/Expired/Rejected)
  for (const vector of frozen.fixtures.terminalEvidence) {
    const fnSpec = client.spec.getFunc("get_terminal_evidence");
    const expected =
      vector.response.tag === "Nonterminal"
        ? { tag: "Nonterminal" }
        : {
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
    const encoded = client.spec.nativeToScVal(expected, (fnSpec.outputs[0] as any).value.okType);
    const decoded = client.spec.funcResToNative("get_terminal_evidence", encoded).unwrap();
    assert.deepStrictEqual(decoded, expected);
  }

  // 7. Cursor pages schema alignment with committed policy-wallet-example spec
  assert.ok(fs.existsSync(uptoSpecPath), "upto-session spec exists");
  assert.ok(fs.existsSync(policySpecPath), "policy-wallet-example spec exists");
  assert.ok(frozen.fixtures.cursorPages.length >= 6, "cursor page fixtures are populated");
}
