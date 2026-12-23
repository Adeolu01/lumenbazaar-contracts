// Deterministic wall-clock estimation helpers for ledger-sequence expiry windows.
//
// IMPORTANT: On-chain expiry in `upto-session` is enforced strictly by Soroban
// ledger sequence (`current_ledger >= expires_at_ledger`). Every wall-clock value
// returned by this module is an ESTIMATE ONLY and never replaces on-chain ledger
// sequence checks.

/** Minimum supported ledger close interval in seconds (fast network bound). */
export const MIN_LEDGER_CLOSE_TIME_SECONDS = 3;

/** Nominal ledger close interval in seconds on Stellar / Soroban. */
export const NOMINAL_LEDGER_CLOSE_TIME_SECONDS = 5;

/** Maximum supported ledger close interval in seconds (slow network bound). */
export const MAX_LEDGER_CLOSE_TIME_SECONDS = 7;

/** Maximum supported magnitude of client clock skew in seconds (+/- 5 minutes). */
export const MAX_SUPPORTED_CLIENT_SKEW_SECONDS = 300;

/** Contract-enforced maximum session duration in ledgers (~24 hours at 5s/ledger). */
export const MAX_SESSION_DURATION_LEDGERS = 17_280;

/** Explicit disclaimer attached to every wall-clock estimate object. */
export const WALL_CLOCK_ESTIMATE_DISCLAIMER =
  "Wall-clock timestamps and submission windows are estimates only and never replace on-chain ledger sequence checks.";

/** Supported range of ledger close times used to bound wall-clock estimates. */
export interface LedgerCloseTimeRange {
  readonly minCloseSeconds: number;
  readonly nominalCloseSeconds: number;
  readonly maxCloseSeconds: number;
}

/** Default supported Stellar/Soroban ledger close-time range (3s / 5s / 7s). */
export const DEFAULT_LEDGER_CLOSE_TIME_RANGE: Readonly<LedgerCloseTimeRange> = Object.freeze({
  minCloseSeconds: MIN_LEDGER_CLOSE_TIME_SECONDS,
  nominalCloseSeconds: NOMINAL_LEDGER_CLOSE_TIME_SECONDS,
  maxCloseSeconds: MAX_LEDGER_CLOSE_TIME_SECONDS,
});

/**
 * Inputs for computing a deterministic wall-clock estimate of a session's expiry
 * and safe client submission windows.
 *
 * `clientClockSkewSeconds` is signed:
 * - Positive (`> 0`): client clock is AHEAD of network close time.
 * - Negative (`< 0`): client clock is BEHIND network close time.
 */
export interface ExpiryWallClockEstimateInput {
  readonly referenceLedger: number;
  readonly referenceTimestampSeconds: number;
  readonly expiresAtLedger: number;
  /** Signed client clock skew in seconds (positive = client ahead, negative = client behind). */
  readonly clientClockSkewSeconds?: number;
  /** Extra ledger buffer reserved for transaction propagation and inclusion. */
  readonly safetyMarginLedgers?: number;
  /** Supported ledger close-time range; defaults to 3s / 5s / 7s. */
  readonly closeTimeRange?: LedgerCloseTimeRange;
}

/**
 * Wall-clock expiry and submission-window estimates derived from a ledger
 * sequence anchor. Every timestamp is explicitly labeled as an estimate.
 */
export interface ExpiryWallClockEstimate {
  readonly isEstimateOnly: true;
  readonly authoritativeSource: "on_chain_ledger_sequence";
  readonly disclaimer: string;
  readonly referenceLedger: number;
  readonly referenceTimestampSeconds: number;
  readonly expiresAtLedger: number;
  readonly ledgersRemaining: number;
  /** Authoritative at `referenceLedger`: `referenceLedger >= expiresAtLedger`. */
  readonly isExpiredAtReferenceLedger: boolean;
  readonly clientClockSkewSeconds: number;
  readonly safetyMarginLedgers: number;
  readonly closeTimeRange: Readonly<LedgerCloseTimeRange>;
  /** Estimated earliest network Unix timestamp (s) when `expiresAtLedger` could close (fast ledgers). */
  readonly estimatedEarliestExpiryTimestampSeconds: number;
  /** Estimated nominal network Unix timestamp (s) when `expiresAtLedger` closes (nominal ledgers). */
  readonly estimatedNominalExpiryTimestampSeconds: number;
  /** Estimated latest network Unix timestamp (s) when `expiresAtLedger` could close (slow ledgers). */
  readonly estimatedLatestExpiryTimestampSeconds: number;
  /**
   * Estimated latest client-clock Unix timestamp (s) to submit a pre-expiry action
   * (`settle`, `cancel`, `reject`, `extend_session_expiry`) so it still lands before
   * `expiresAtLedger` under fast ledgers and client clock skew.
   */
  readonly estimatedLatestSafePreExpirySubmitTimestampSeconds: number;
  /**
   * Estimated earliest client-clock Unix timestamp (s) to submit `recover_expired`
   * so it lands at or after `expiresAtLedger` under slow ledgers and client clock skew.
   */
  readonly estimatedEarliestSafeRecoverySubmitTimestampSeconds: number;
}

export type SubmissionWindowEstimateStatus =
  | "safe_pre_expiry_estimate"
  | "ambiguous_boundary_estimate"
  | "safe_post_expiry_estimate";

export interface SubmissionWindowEstimate {
  readonly isEstimateOnly: true;
  readonly authoritativeSource: "on_chain_ledger_sequence";
  readonly disclaimer: string;
  readonly observedClientTimestampSeconds: number;
  readonly statusEstimate: SubmissionWindowEstimateStatus;
  readonly estimatedPreExpirySafe: boolean;
  readonly estimatedRecoverySafe: boolean;
}

export interface TargetExpiryLedgerEstimateInput {
  readonly currentLedger: number;
  readonly desiredDurationSeconds: number;
  /** Worst-case signed client skew magnitude to absorb, in seconds. */
  readonly maxClientSkewSeconds?: number;
  readonly closeTimeRange?: LedgerCloseTimeRange;
}

export interface TargetExpiryLedgerEstimate {
  readonly isEstimateOnly: true;
  readonly authoritativeSource: "on_chain_ledger_sequence";
  readonly disclaimer: string;
  readonly currentLedger: number;
  readonly estimatedExpiresAtLedger: number;
  readonly durationLedgers: number;
  readonly clampedToMaxDuration: boolean;
}

const MAX_U32 = 4_294_967_295;

function assertNonNegativeSafeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
}

function assertU32(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new RangeError(`${name} must be a u32 integer between 0 and ${MAX_U32}`);
  }
}

function validateCloseTimeRange(range: LedgerCloseTimeRange): Readonly<LedgerCloseTimeRange> {
  if (
    !Number.isFinite(range.minCloseSeconds) ||
    !Number.isFinite(range.nominalCloseSeconds) ||
    !Number.isFinite(range.maxCloseSeconds)
  ) {
    throw new RangeError("closeTimeRange values must be finite numbers");
  }
  if (
    range.minCloseSeconds < MIN_LEDGER_CLOSE_TIME_SECONDS ||
    range.maxCloseSeconds > MAX_LEDGER_CLOSE_TIME_SECONDS ||
    range.minCloseSeconds > range.nominalCloseSeconds ||
    range.nominalCloseSeconds > range.maxCloseSeconds
  ) {
    throw new RangeError(
      `closeTimeRange must satisfy ${MIN_LEDGER_CLOSE_TIME_SECONDS} <= min <= nominal <= max <= ${MAX_LEDGER_CLOSE_TIME_SECONDS}`,
    );
  }
  return Object.freeze({
    minCloseSeconds: range.minCloseSeconds,
    nominalCloseSeconds: range.nominalCloseSeconds,
    maxCloseSeconds: range.maxCloseSeconds,
  });
}

function validateSkew(skewSeconds: number): number {
  if (
    !Number.isFinite(skewSeconds) ||
    Math.abs(skewSeconds) > MAX_SUPPORTED_CLIENT_SKEW_SECONDS
  ) {
    throw new RangeError(
      `clientClockSkewSeconds must be finite and within [-${MAX_SUPPORTED_CLIENT_SKEW_SECONDS}, ${MAX_SUPPORTED_CLIENT_SKEW_SECONDS}]`,
    );
  }
  return skewSeconds;
}

/**
 * Computes deterministic wall-clock estimates for session expiry and safe
 * pre-expiry / recovery submission windows.
 *
 * Never reads `Date.now()` or live network timing; callers supply the ledger
 * sequence and timestamp anchor from a verified RPC response or test fixture.
 */
export function estimateSessionExpiryWallClock(
  input: ExpiryWallClockEstimateInput,
): ExpiryWallClockEstimate {
  assertU32(input.referenceLedger, "referenceLedger");
  assertU32(input.expiresAtLedger, "expiresAtLedger");
  assertNonNegativeSafeInt(input.referenceTimestampSeconds, "referenceTimestampSeconds");

  const clientClockSkewSeconds = validateSkew(input.clientClockSkewSeconds ?? 0);
  const safetyMarginLedgers = input.safetyMarginLedgers ?? 2;
  assertNonNegativeSafeInt(safetyMarginLedgers, "safetyMarginLedgers");
  const closeTimeRange = validateCloseTimeRange(
    input.closeTimeRange ?? DEFAULT_LEDGER_CLOSE_TIME_RANGE,
  );

  const isExpiredAtReferenceLedger = input.referenceLedger >= input.expiresAtLedger;
  const ledgersRemaining = isExpiredAtReferenceLedger
    ? 0
    : input.expiresAtLedger - input.referenceLedger;

  // Network-time bounds for when `expiresAtLedger` closes.
  const estimatedEarliestExpiryTimestampSeconds =
    input.referenceTimestampSeconds + ledgersRemaining * closeTimeRange.minCloseSeconds;
  const estimatedNominalExpiryTimestampSeconds =
    input.referenceTimestampSeconds + ledgersRemaining * closeTimeRange.nominalCloseSeconds;
  const estimatedLatestExpiryTimestampSeconds =
    input.referenceTimestampSeconds + ledgersRemaining * closeTimeRange.maxCloseSeconds;

  // Convert network-time bounds to client-clock time:
  //   client_time = network_time + clientClockSkewSeconds
  //
  // For pre-expiry actions (must land at <= expiresAtLedger - 1):
  //   We assume fast ledgers (`minCloseSeconds`) and reserve `safetyMarginLedgers`
  //   plus at least 1 ledger before expiry.
  const safePreExpiryLedgers = Math.max(0, ledgersRemaining - safetyMarginLedgers - 1);
  const preExpiryNetworkDeadline =
    input.referenceTimestampSeconds + safePreExpiryLedgers * closeTimeRange.minCloseSeconds;
  // When client clock is behind (skew < 0), client_time is lower than network_time,
  // so adding `clientClockSkewSeconds` shifts the client deadline earlier.
  // When client clock is ahead (skew > 0), client_time is higher than network_time,
  // but to guard against unmeasured skew drift we subtract |skew| for conservative safety.
  const estimatedLatestSafePreExpirySubmitTimestampSeconds = Math.max(
    0,
    Math.floor(preExpiryNetworkDeadline - Math.abs(clientClockSkewSeconds)),
  );

  // For post-expiry recovery (must land at >= expiresAtLedger):
  //   We assume slow ledgers (`maxCloseSeconds`) and add `safetyMarginLedgers`,
  //   then add |skew| so recovery is not submitted prematurely by a fast client clock.
  const safeRecoveryNetworkTime = isExpiredAtReferenceLedger
    ? input.referenceTimestampSeconds
    : input.referenceTimestampSeconds +
      (ledgersRemaining + safetyMarginLedgers) * closeTimeRange.maxCloseSeconds;
  const estimatedEarliestSafeRecoverySubmitTimestampSeconds = Math.ceil(
    safeRecoveryNetworkTime + Math.abs(clientClockSkewSeconds),
  );

  return Object.freeze({
    isEstimateOnly: true,
    authoritativeSource: "on_chain_ledger_sequence",
    disclaimer: WALL_CLOCK_ESTIMATE_DISCLAIMER,
    referenceLedger: input.referenceLedger,
    referenceTimestampSeconds: input.referenceTimestampSeconds,
    expiresAtLedger: input.expiresAtLedger,
    ledgersRemaining,
    isExpiredAtReferenceLedger,
    clientClockSkewSeconds,
    safetyMarginLedgers,
    closeTimeRange,
    estimatedEarliestExpiryTimestampSeconds,
    estimatedNominalExpiryTimestampSeconds,
    estimatedLatestExpiryTimestampSeconds,
    estimatedLatestSafePreExpirySubmitTimestampSeconds,
    estimatedEarliestSafeRecoverySubmitTimestampSeconds,
  });
}

/**
 * Classifies an observed client wall-clock timestamp against an
 * `ExpiryWallClockEstimate`. Always labeled as an estimate only.
 */
export function evaluateSubmissionWindowEstimate(
  estimate: ExpiryWallClockEstimate,
  observedClientTimestampSeconds: number,
): SubmissionWindowEstimate {
  assertNonNegativeSafeInt(observedClientTimestampSeconds, "observedClientTimestampSeconds");

  let statusEstimate: SubmissionWindowEstimateStatus;
  let estimatedPreExpirySafe = false;
  let estimatedRecoverySafe = false;

  if (
    !estimate.isExpiredAtReferenceLedger &&
    estimate.ledgersRemaining > estimate.safetyMarginLedgers &&
    observedClientTimestampSeconds <= estimate.estimatedLatestSafePreExpirySubmitTimestampSeconds
  ) {
    statusEstimate = "safe_pre_expiry_estimate";
    estimatedPreExpirySafe = true;
  } else if (
    observedClientTimestampSeconds >= estimate.estimatedEarliestSafeRecoverySubmitTimestampSeconds
  ) {
    statusEstimate = "safe_post_expiry_estimate";
    estimatedRecoverySafe = true;
  } else {
    statusEstimate = "ambiguous_boundary_estimate";
  }

  return Object.freeze({
    isEstimateOnly: true,
    authoritativeSource: "on_chain_ledger_sequence",
    disclaimer: WALL_CLOCK_ESTIMATE_DISCLAIMER,
    observedClientTimestampSeconds,
    statusEstimate,
    estimatedPreExpirySafe,
    estimatedRecoverySafe,
  });
}

/**
 * Converts a desired wall-clock session duration into a conservative target
 * `expires_at_ledger` estimate using the slowest close-time bound and optional
 * client skew padding, clamped to `MAX_SESSION_DURATION_LEDGERS`.
 */
export function estimateTargetExpiryLedger(
  input: TargetExpiryLedgerEstimateInput,
): TargetExpiryLedgerEstimate {
  assertU32(input.currentLedger, "currentLedger");
  if (!Number.isFinite(input.desiredDurationSeconds) || input.desiredDurationSeconds <= 0) {
    throw new RangeError("desiredDurationSeconds must be a positive finite number");
  }
  const skewPadding = Math.abs(validateSkew(input.maxClientSkewSeconds ?? 0));
  const closeTimeRange = validateCloseTimeRange(
    input.closeTimeRange ?? DEFAULT_LEDGER_CLOSE_TIME_RANGE,
  );

  // Use the fast close-time bound (`minCloseSeconds`) so the session does not
  // expire earlier than `desiredDurationSeconds + skewPadding` even if ledgers
  // close at the fastest supported cadence.
  const rawLedgers = Math.ceil(
    (input.desiredDurationSeconds + skewPadding) / closeTimeRange.minCloseSeconds,
  );
  const clampedToMaxDuration = rawLedgers > MAX_SESSION_DURATION_LEDGERS;
  const durationLedgers = Math.min(Math.max(1, rawLedgers), MAX_SESSION_DURATION_LEDGERS);
  const estimatedExpiresAtLedger = input.currentLedger + durationLedgers;
  assertU32(estimatedExpiresAtLedger, "estimatedExpiresAtLedger");

  return Object.freeze({
    isEstimateOnly: true,
    authoritativeSource: "on_chain_ledger_sequence",
    disclaimer: WALL_CLOCK_ESTIMATE_DISCLAIMER,
    currentLedger: input.currentLedger,
    estimatedExpiresAtLedger,
    durationLedgers,
    clampedToMaxDuration,
  });
}
