import assert from "node:assert/strict";
import test from "node:test";
import {
  AmbiguousSubmissionError,
  RollbackSequenceError,
  buildFreshRollbackEnvelope,
  executeRollbackWithReconciliation,
} from "./rollback-sequence-safety.mjs";

const SOURCE = "GAIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCF6M";
const DEPLOYMENT_ID = "CDRYRUNOLD0000000000000000000000000000000000000000000001";
const NETWORK_ID = "aa".repeat(32);

test("rebuilds rollback envelope from fresh account sequence after intervening tx (#345)", () => {
  // deploy=101, initialize=102, intervening=103 -> current sequence on chain is 103
  const envelope = buildFreshRollbackEnvelope({
    sourceAccount: SOURCE,
    currentAccountSequence: 103,
    consumedSequences: [101, 102, 103],
    targetDeploymentId: DEPLOYMENT_ID,
    expectedNetworkId: NETWORK_ID,
  });
  assert.equal(envelope.sequence, "104");

  const receipt = executeRollbackWithReconciliation({
    envelope,
    expectedDeploymentId: DEPLOYMENT_ID,
    expectedNetworkId: NETWORK_ID,
    submitFn: (env) => ({ status: "committed", txHash: `tx-${env.sequence}` }),
  });
  assert.equal(receipt.committedSequence, "104");
});

test("stops for reconciliation on ambiguous submission and blocks consumed sequence or redirected target (#345)", () => {
  assert.throws(
    () =>
      buildFreshRollbackEnvelope({
        sourceAccount: SOURCE,
        currentAccountSequence: 102,
        consumedSequences: [101, 102, 103],
        targetDeploymentId: DEPLOYMENT_ID,
        expectedNetworkId: NETWORK_ID,
      }),
    RollbackSequenceError,
  );

  const envelope = buildFreshRollbackEnvelope({
    sourceAccount: SOURCE,
    currentAccountSequence: 105,
    consumedSequences: [101, 102, 103, 104, 105],
    targetDeploymentId: DEPLOYMENT_ID,
    expectedNetworkId: NETWORK_ID,
  });

  assert.throws(
    () =>
      executeRollbackWithReconciliation({
        envelope,
        expectedDeploymentId: "CDOTHERDEPLOYMENT",
        expectedNetworkId: NETWORK_ID,
        submitFn: () => ({ status: "committed", txHash: "tx-106" }),
      }),
    RollbackSequenceError,
  );

  assert.throws(
    () =>
      executeRollbackWithReconciliation({
        envelope,
        expectedDeploymentId: DEPLOYMENT_ID,
        expectedNetworkId: NETWORK_ID,
        submitFn: () => ({ status: "ambiguous" }),
      }),
    AmbiguousSubmissionError,
  );
});
