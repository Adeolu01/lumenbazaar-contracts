import { createHash } from "node:crypto";

export class RollbackSequenceError extends Error {}
export class AmbiguousSubmissionError extends Error {}

export function buildFreshRollbackEnvelope({
  sourceAccount,
  currentAccountSequence,
  consumedSequences = [],
  targetDeploymentId,
  expectedNetworkId,
  action = "restore_active_route",
}) {
  const freshSeq = BigInt(currentAccountSequence) + 1n;
  const consumed = new Set(consumedSequences.map((s) => BigInt(s)));
  if (consumed.has(freshSeq)) {
    throw new RollbackSequenceError(
      `Refusing to reuse already-consumed sequence number ${freshSeq.toString()}`,
    );
  }
  const intentDigest = createHash("sha256")
    .update(
      JSON.stringify({
        sourceAccount,
        sequence: freshSeq.toString(),
        targetDeploymentId,
        expectedNetworkId,
        action,
      }),
      "utf8",
    )
    .digest("hex");

  return {
    sourceAccount,
    sequence: freshSeq.toString(),
    targetDeploymentId,
    expectedNetworkId,
    action,
    intentDigest,
  };
}

export function executeRollbackWithReconciliation({
  envelope,
  submitFn,
  expectedDeploymentId,
  expectedNetworkId,
}) {
  if (envelope.targetDeploymentId !== expectedDeploymentId) {
    throw new RollbackSequenceError(
      `Rollback target mismatch: expected ${expectedDeploymentId}, got ${envelope.targetDeploymentId}`,
    );
  }
  if (envelope.expectedNetworkId !== expectedNetworkId) {
    throw new RollbackSequenceError("Rollback network ID mismatch");
  }

  const outcome = submitFn(envelope);
  if (outcome.status === "ambiguous" || outcome.status === "timeout") {
    throw new AmbiguousSubmissionError(
      `Submission outcome "${outcome.status}" for sequence ${envelope.sequence}; stop for operator reconciliation`,
    );
  }
  if (outcome.status !== "committed") {
    throw new RollbackSequenceError(
      `Rollback submission rejected with status "${outcome.status}" at sequence ${envelope.sequence}`,
    );
  }

  return {
    committedSequence: envelope.sequence,
    intentDigest: envelope.intentDigest,
    txHash: outcome.txHash,
  };
}
