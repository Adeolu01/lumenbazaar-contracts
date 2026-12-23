import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { compareLifecycleParity, MAINNET_EQUIVALENCE_DISCLAIMER } from "./lifecycle-parity.mjs";
import { repoRoot } from "./stellar-cli.mjs";

const testnetEvidence = JSON.parse(
  readFileSync(join(repoRoot, "artifacts", "testnet", "lifecycle-2026-10-07.json"), "utf8"),
);

function cloneWithLocalNondeterminism(evidence) {
  const copy = structuredClone(evidence);
  copy.network = "local-sandbox";
  copy.contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
  for (const op of copy.successfulOperations) {
    op.transactionHash = "0".repeat(64);
    op.ledger = 42;
    op.createdAt = "2026-12-01T00:00:00Z";
    if (op.event && op.event.expiresAtLedger !== undefined) {
      op.event.expiresAtLedger = 999;
    }
  }
  for (const rej of copy.rejections) {
    rej.observedAtLedger = 99;
  }
  return copy;
}

test("compareLifecycleParity normalizes nondeterministic ledger/tx fields and passes offline", () => {
  const localTrace = cloneWithLocalNondeterminism(testnetEvidence);
  const result = compareLifecycleParity(localTrace, testnetEvidence);
  assert.equal(result.equal, true);
  assert.equal(result.differences.length, 0);
  assert.equal(result.disclaimer, MAINNET_EQUIVALENCE_DISCLAIMER);
});

test("normalization cannot hide status, amount, authorization, or event differences", () => {
  // 1. Status difference
  const statusDrift = cloneWithLocalNondeterminism(testnetEvidence);
  const firstSessionKey = Object.keys(statusDrift.terminalSessions)[0];
  statusDrift.terminalSessions[firstSessionKey].status = "Cancelled";
  assert.equal(compareLifecycleParity(statusDrift, testnetEvidence).equal, false);

  // 2. Amount difference
  const amountDrift = cloneWithLocalNondeterminism(testnetEvidence);
  amountDrift.balances.afterLifecycle.seller = "6500001";
  assert.equal(compareLifecycleParity(amountDrift, testnetEvidence).equal, false);

  // 3. Authorization difference
  const authDrift = cloneWithLocalNondeterminism(testnetEvidence);
  authDrift.rejections[0].result = "Error(Contract, #99 UnexpectedError)";
  assert.equal(compareLifecycleParity(authDrift, testnetEvidence).equal, false);

  // 4. Event difference
  const eventDrift = cloneWithLocalNondeterminism(testnetEvidence);
  const settledOp = eventDrift.successfulOperations.find((op) => op.name === "settle_session");
  settledOp.event.name = "SessionCancelled";
  assert.equal(compareLifecycleParity(eventDrift, testnetEvidence).equal, false);
});
