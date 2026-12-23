// Deterministic unit tests for ledger close-time skew & wall-clock expiry
// estimates shipped in bindings/upto-session (ledgerExpiryEstimate.ts).
// Offline: zero Date.now() or live network timing dependencies.
//
// Run after building the binding:
//   npm --prefix bindings/upto-session run build
//   node --test scripts/test-ledger-expiry-estimate.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const bindings = await import("../bindings/upto-session/dist/index.js");
const {
  DEFAULT_LEDGER_CLOSE_TIME_RANGE,
  MAX_LEDGER_CLOSE_TIME_SECONDS,
  MAX_SESSION_DURATION_LEDGERS,
  MAX_SUPPORTED_CLIENT_SKEW_SECONDS,
  MIN_LEDGER_CLOSE_TIME_SECONDS,
  NOMINAL_LEDGER_CLOSE_TIME_SECONDS,
  WALL_CLOCK_ESTIMATE_DISCLAIMER,
  estimateSessionExpiryWallClock,
  estimateTargetExpiryLedger,
  evaluateSubmissionWindowEstimate,
} = bindings;

test("bindings explicitly label all wall-clock outputs as estimates only", () => {
  const est = estimateSessionExpiryWallClock({
    referenceLedger: 1_000,
    referenceTimestampSeconds: 1_790_000_000,
    expiresAtLedger: 1_020,
    clientClockSkewSeconds: 0,
    safetyMarginLedgers: 2,
  });

  assert.strictEqual(est.isEstimateOnly, true);
  assert.strictEqual(est.authoritativeSource, "on_chain_ledger_sequence");
  assert.strictEqual(est.disclaimer, WALL_CLOCK_ESTIMATE_DISCLAIMER);
  assert.match(est.disclaimer, /estimates only/i);
  assert.match(est.disclaimer, /never replace on-chain ledger sequence checks/i);

  const windowEst = evaluateSubmissionWindowEstimate(est, 1_790_000_010);
  assert.strictEqual(windowEst.isEstimateOnly, true);
  assert.strictEqual(windowEst.authoritativeSource, "on_chain_ledger_sequence");
  assert.strictEqual(windowEst.disclaimer, WALL_CLOCK_ESTIMATE_DISCLAIMER);

  const targetEst = estimateTargetExpiryLedger({
    currentLedger: 1_000,
    desiredDurationSeconds: 600,
  });
  assert.strictEqual(targetEst.isEstimateOnly, true);
  assert.strictEqual(targetEst.authoritativeSource, "on_chain_ledger_sequence");
  assert.strictEqual(targetEst.disclaimer, WALL_CLOCK_ESTIMATE_DISCLAIMER);
});

test("supported ledger close-time range bounds earliest, nominal, and latest expiry estimates", () => {
  const baseTs = 1_790_000_000;
  const est = estimateSessionExpiryWallClock({
    referenceLedger: 1_000,
    referenceTimestampSeconds: baseTs,
    expiresAtLedger: 1_010,
    clientClockSkewSeconds: 0,
    safetyMarginLedgers: 2,
    closeTimeRange: DEFAULT_LEDGER_CLOSE_TIME_RANGE,
  });

  assert.strictEqual(est.ledgersRemaining, 10);
  assert.strictEqual(est.isExpiredAtReferenceLedger, false);
  assert.strictEqual(
    est.estimatedEarliestExpiryTimestampSeconds,
    baseTs + 10 * MIN_LEDGER_CLOSE_TIME_SECONDS,
  );
  assert.strictEqual(
    est.estimatedNominalExpiryTimestampSeconds,
    baseTs + 10 * NOMINAL_LEDGER_CLOSE_TIME_SECONDS,
  );
  assert.strictEqual(
    est.estimatedLatestExpiryTimestampSeconds,
    baseTs + 10 * MAX_LEDGER_CLOSE_TIME_SECONDS,
  );
  assert.ok(
    est.estimatedEarliestExpiryTimestampSeconds < est.estimatedNominalExpiryTimestampSeconds &&
      est.estimatedNominalExpiryTimestampSeconds < est.estimatedLatestExpiryTimestampSeconds,
  );
});

test("positive and negative client clock skew symmetrically widen the ambiguous boundary window", () => {
  const baseTs = 1_790_000_000;
  const zeroSkew = estimateSessionExpiryWallClock({
    referenceLedger: 1_000,
    referenceTimestampSeconds: baseTs,
    expiresAtLedger: 1_100,
    clientClockSkewSeconds: 0,
    safetyMarginLedgers: 2,
  });
  const positiveSkew = estimateSessionExpiryWallClock({
    referenceLedger: 1_000,
    referenceTimestampSeconds: baseTs,
    expiresAtLedger: 1_100,
    clientClockSkewSeconds: 30,
    safetyMarginLedgers: 2,
  });
  const negativeSkew = estimateSessionExpiryWallClock({
    referenceLedger: 1_000,
    referenceTimestampSeconds: baseTs,
    expiresAtLedger: 1_100,
    clientClockSkewSeconds: -30,
    safetyMarginLedgers: 2,
  });

  // Both +30s and -30s skew pull the safe pre-expiry deadline earlier by 30s
  // and push the safe recovery window later by 30s.
  assert.strictEqual(
    positiveSkew.estimatedLatestSafePreExpirySubmitTimestampSeconds,
    zeroSkew.estimatedLatestSafePreExpirySubmitTimestampSeconds - 30,
  );
  assert.strictEqual(
    negativeSkew.estimatedLatestSafePreExpirySubmitTimestampSeconds,
    zeroSkew.estimatedLatestSafePreExpirySubmitTimestampSeconds - 30,
  );
  assert.strictEqual(
    positiveSkew.estimatedEarliestSafeRecoverySubmitTimestampSeconds,
    zeroSkew.estimatedEarliestSafeRecoverySubmitTimestampSeconds + 30,
  );
  assert.strictEqual(
    negativeSkew.estimatedEarliestSafeRecoverySubmitTimestampSeconds,
    zeroSkew.estimatedEarliestSafeRecoverySubmitTimestampSeconds + 30,
  );

  // Earliest safe pre-expiry, ambiguous boundary, and earliest safe recovery transitions.
  const pre = evaluateSubmissionWindowEstimate(
    negativeSkew,
    negativeSkew.estimatedLatestSafePreExpirySubmitTimestampSeconds,
  );
  assert.strictEqual(pre.statusEstimate, "safe_pre_expiry_estimate");
  assert.strictEqual(pre.estimatedPreExpirySafe, true);
  assert.strictEqual(pre.estimatedRecoverySafe, false);

  const ambiguousStart = evaluateSubmissionWindowEstimate(
    negativeSkew,
    negativeSkew.estimatedLatestSafePreExpirySubmitTimestampSeconds + 1,
  );
  assert.strictEqual(ambiguousStart.statusEstimate, "ambiguous_boundary_estimate");
  assert.strictEqual(ambiguousStart.estimatedPreExpirySafe, false);
  assert.strictEqual(ambiguousStart.estimatedRecoverySafe, false);

  const ambiguousEnd = evaluateSubmissionWindowEstimate(
    positiveSkew,
    positiveSkew.estimatedEarliestSafeRecoverySubmitTimestampSeconds - 1,
  );
  assert.strictEqual(ambiguousEnd.statusEstimate, "ambiguous_boundary_estimate");

  const recovery = evaluateSubmissionWindowEstimate(
    positiveSkew,
    positiveSkew.estimatedEarliestSafeRecoverySubmitTimestampSeconds,
  );
  assert.strictEqual(recovery.statusEstimate, "safe_post_expiry_estimate");
  assert.strictEqual(recovery.estimatedPreExpirySafe, false);
  assert.strictEqual(recovery.estimatedRecoverySafe, true);
});

test("exact expiry-ledger boundary matches on-chain contract enforcement (referenceLedger >= expiresAtLedger)", () => {
  const baseTs = 1_790_000_000;
  const before = estimateSessionExpiryWallClock({
    referenceLedger: 499,
    referenceTimestampSeconds: baseTs,
    expiresAtLedger: 500,
    clientClockSkewSeconds: 0,
    safetyMarginLedgers: 0,
  });
  assert.strictEqual(before.isExpiredAtReferenceLedger, false);
  assert.strictEqual(before.ledgersRemaining, 1);

  const atExpiry = estimateSessionExpiryWallClock({
    referenceLedger: 500,
    referenceTimestampSeconds: baseTs,
    expiresAtLedger: 500,
    clientClockSkewSeconds: 0,
    safetyMarginLedgers: 0,
  });
  assert.strictEqual(atExpiry.isExpiredAtReferenceLedger, true);
  assert.strictEqual(atExpiry.ledgersRemaining, 0);
  const atWindow = evaluateSubmissionWindowEstimate(atExpiry, baseTs);
  assert.strictEqual(atWindow.statusEstimate, "safe_post_expiry_estimate");
  assert.strictEqual(atWindow.estimatedPreExpirySafe, false);
  assert.strictEqual(atWindow.estimatedRecoverySafe, true);

  const pastExpiry = estimateSessionExpiryWallClock({
    referenceLedger: 505,
    referenceTimestampSeconds: baseTs,
    expiresAtLedger: 500,
    clientClockSkewSeconds: -15,
    safetyMarginLedgers: 2,
  });
  assert.strictEqual(pastExpiry.isExpiredAtReferenceLedger, true);
  assert.strictEqual(pastExpiry.ledgersRemaining, 0);
});

test("estimateTargetExpiryLedger pads for skew using fast close-time bound and clamps to max duration", () => {
  const normal = estimateTargetExpiryLedger({
    currentLedger: 10_000,
    desiredDurationSeconds: 300,
    maxClientSkewSeconds: -30,
  });
  // ceil((300 + 30) / 3) = 110 ledgers
  assert.strictEqual(normal.durationLedgers, 110);
  assert.strictEqual(normal.estimatedExpiresAtLedger, 10_110);
  assert.strictEqual(normal.clampedToMaxDuration, false);

  const clamped = estimateTargetExpiryLedger({
    currentLedger: 10_000,
    desiredDurationSeconds: 1_000_000,
    maxClientSkewSeconds: 60,
  });
  assert.strictEqual(clamped.durationLedgers, MAX_SESSION_DURATION_LEDGERS);
  assert.strictEqual(clamped.estimatedExpiresAtLedger, 10_000 + MAX_SESSION_DURATION_LEDGERS);
  assert.strictEqual(clamped.clampedToMaxDuration, true);
});

test("invalid close-time ranges, out-of-bounds skew, or invalid ledgers fail closed", () => {
  assert.throws(
    () =>
      estimateSessionExpiryWallClock({
        referenceLedger: 100,
        referenceTimestampSeconds: 1_790_000_000,
        expiresAtLedger: 200,
        clientClockSkewSeconds: MAX_SUPPORTED_CLIENT_SKEW_SECONDS + 1,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      estimateSessionExpiryWallClock({
        referenceLedger: 100,
        referenceTimestampSeconds: 1_790_000_000,
        expiresAtLedger: 200,
        clientClockSkewSeconds: -(MAX_SUPPORTED_CLIENT_SKEW_SECONDS + 1),
      }),
    RangeError,
  );
  assert.throws(
    () =>
      estimateSessionExpiryWallClock({
        referenceLedger: 100,
        referenceTimestampSeconds: 1_790_000_000,
        expiresAtLedger: 200,
        closeTimeRange: { minCloseSeconds: 2, nominalCloseSeconds: 5, maxCloseSeconds: 7 },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      estimateSessionExpiryWallClock({
        referenceLedger: -1,
        referenceTimestampSeconds: 1_790_000_000,
        expiresAtLedger: 200,
      }),
    RangeError,
  );
});
