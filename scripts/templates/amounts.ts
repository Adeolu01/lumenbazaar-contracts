// Hand-written helpers copied into the generated binding by
// scripts/generate-bindings.mjs. Edit this template, not the copy in
// bindings/upto-session/src.
//
// Pure integer (bigint) stroop arithmetic and transaction fee ceiling preflight
// checks. Evaluates simulated Soroban resource fees and classic inclusion fees
// against caller-supplied or network-default ceilings before any signer is
// invoked.
import { Networks } from "@stellar/stellar-sdk";

export type FeeCeilingNetwork = "testnet" | "standalone";

export type StroopsInput = bigint | number | string;

export interface FeeCeilingConfig {
  /** Maximum allowed total transaction fee in stroops (`classic + resource`). */
  readonly maxTotalFeeStroops: bigint;
  /** Optional maximum allowed simulated Soroban resource fee in stroops. */
  readonly maxResourceFeeStroops?: bigint;
  /** Optional maximum allowed classic (base/inclusion) fee in stroops. */
  readonly maxClassicFeeStroops?: bigint;
}

export interface FeeCeilingInput {
  maxTotalFeeStroops?: StroopsInput;
  maxResourceFeeStroops?: StroopsInput;
  maxClassicFeeStroops?: StroopsInput;
}

/**
 * Default per-network fee ceilings in stroops.
 *
 * Pubnet and Futurenet are intentionally absent so unsupported networks fail
 * closed rather than silently inheriting a default ceiling.
 */
export const DEFAULT_NETWORK_FEE_CEILINGS: Readonly<
  Record<FeeCeilingNetwork, Readonly<FeeCeilingConfig>>
> = Object.freeze({
  testnet: Object.freeze({
    maxTotalFeeStroops: 10_000_000n,
    maxResourceFeeStroops: 9_900_000n,
    maxClassicFeeStroops: 100_000n,
  }),
  standalone: Object.freeze({
    maxTotalFeeStroops: 10_000_000n,
    maxResourceFeeStroops: 9_900_000n,
    maxClassicFeeStroops: 100_000n,
  }),
});

export interface TransactionFeeBreakdown {
  /** Total transaction fee in stroops (`classicFeeStroops + resourceFeeStroops`). */
  readonly totalFeeStroops: bigint;
  /** Classic (base/inclusion) fee component in stroops. */
  readonly classicFeeStroops: bigint;
  /** Simulated Soroban resource fee component in stroops. */
  readonly resourceFeeStroops: bigint;
}

export type FeeCeilingViolationComponent = "total" | "resource" | "classic";

export interface FeeCeilingViolation {
  readonly component: FeeCeilingViolationComponent;
  readonly actualStroops: bigint;
  readonly ceilingStroops: bigint;
  readonly excessStroops: bigint;
}

export interface FeePreflightApproved {
  readonly allowed: true;
  readonly status: "within_ceiling";
  readonly network: FeeCeilingNetwork;
  readonly fees: TransactionFeeBreakdown;
  readonly ceiling: Readonly<FeeCeilingConfig>;
  readonly headroomStroops: bigint;
}

export interface FeePreflightRejected {
  readonly allowed: false;
  readonly status: "exceeds_ceiling";
  readonly network: FeeCeilingNetwork;
  readonly fees: TransactionFeeBreakdown;
  readonly ceiling: Readonly<FeeCeilingConfig>;
  readonly violations: readonly FeeCeilingViolation[];
}

export type FeePreflightResult = FeePreflightApproved | FeePreflightRejected;

export interface FeeInspectableTransaction {
  built?: {
    fee?: StroopsInput;
    toEnvelope?: () => unknown;
  };
  simulation?: unknown;
  totalFeeStroops?: StroopsInput;
  resourceFeeStroops?: StroopsInput;
}

export interface FeePreflightOptions {
  networkPassphrase: string;
  feeCeiling?: FeeCeilingInput;
}

const CANONICAL_UINT = /^\d+$/;

/**
 * Parses a non-negative integer stroop amount into `bigint` without
 * floating-point rounding.
 */
export function parseStroops(value: StroopsInput, label = "amount"): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new RangeError(`${label} must be a non-negative integer in stroops`);
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(
        `${label} must be a non-negative safe integer in stroops (pass bigint or base-10 string for values above MAX_SAFE_INTEGER)`,
      );
    }
    return BigInt(value);
  }
  if (typeof value === "string") {
    if (!CANONICAL_UINT.test(value)) {
      throw new RangeError(`${label} must be a canonical base-10 non-negative integer string in stroops`);
    }
    return BigInt(value);
  }
  throw new RangeError(`${label} must be a bigint, safe integer, or base-10 integer string in stroops`);
}

/**
 * Resolves a supported network passphrase for default fee ceilings.
 * Fails closed on unsupported networks such as pubnet or unknown passphrases.
 */
export function resolveFeeCeilingNetwork(networkPassphrase: string): FeeCeilingNetwork {
  if (typeof networkPassphrase !== "string" || networkPassphrase.trim() === "") {
    throw new RangeError("networkPassphrase must be a non-empty string");
  }
  if (networkPassphrase === Networks.TESTNET) {
    return "testnet";
  }
  if (networkPassphrase === Networks.STANDALONE) {
    return "standalone";
  }
  throw new RangeError(
    `unsupported network for transaction fee ceiling defaults: "${networkPassphrase}"`,
  );
}

/**
 * Resolves effective fee ceilings by combining network defaults with any
 * caller-supplied overrides using exact integer arithmetic.
 */
export function resolveFeeCeiling(
  networkPassphrase: string,
  override?: FeeCeilingInput,
): Readonly<FeeCeilingConfig> {
  const network = resolveFeeCeilingNetwork(networkPassphrase);
  const defaults = DEFAULT_NETWORK_FEE_CEILINGS[network];

  if (override === undefined) {
    return defaults;
  }
  if (override === null || typeof override !== "object") {
    throw new RangeError("feeCeiling must be an object when provided");
  }

  const hasCustomTotal = override.maxTotalFeeStroops !== undefined;
  const maxTotalFeeStroops = hasCustomTotal
    ? parseStroops(override.maxTotalFeeStroops!, "maxTotalFeeStroops")
    : defaults.maxTotalFeeStroops;

  const maxResourceFeeStroops =
    override.maxResourceFeeStroops !== undefined
      ? parseStroops(override.maxResourceFeeStroops, "maxResourceFeeStroops")
      : hasCustomTotal
        ? undefined
        : defaults.maxResourceFeeStroops;

  const maxClassicFeeStroops =
    override.maxClassicFeeStroops !== undefined
      ? parseStroops(override.maxClassicFeeStroops, "maxClassicFeeStroops")
      : hasCustomTotal
        ? undefined
        : defaults.maxClassicFeeStroops;

  return Object.freeze({
    maxTotalFeeStroops,
    ...(maxResourceFeeStroops !== undefined ? { maxResourceFeeStroops } : {}),
    ...(maxClassicFeeStroops !== undefined ? { maxClassicFeeStroops } : {}),
  });
}

function readSimulationMinResourceFee(simulation: unknown): StroopsInput | undefined {
  if (!simulation || typeof simulation !== "object" || !("minResourceFee" in simulation)) {
    return undefined;
  }
  const raw = (simulation as { minResourceFee?: unknown }).minResourceFee;
  if (typeof raw === "bigint" || typeof raw === "number" || typeof raw === "string") {
    return raw;
  }
  return undefined;
}

function readEnvelopeResourceFee(built: FeeInspectableTransaction["built"]): StroopsInput | undefined {
  try {
    const envelope = built?.toEnvelope?.() as
      | { value?: (() => unknown) | unknown }
      | undefined;
    const inner = (typeof envelope?.value === "function" ? envelope.value() : envelope?.value) as
      | { tx?: () => { ext?: () => { sorobanData?: () => { resourceFee?: () => unknown } } } }
      | undefined;
    const raw = inner?.tx?.()?.ext?.()?.sorobanData?.()?.resourceFee?.();
    if (raw === undefined || raw === null) {
      return undefined;
    }
    if (typeof raw === "bigint" || typeof raw === "number" || typeof raw === "string") {
      return raw;
    }
    if (typeof raw === "object" && typeof (raw as { toString?: unknown }).toString === "function") {
      return String(raw);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Extracts exact integer total, classic, and Soroban resource fee components
 * from a simulated or assembled transaction.
 */
export function extractTransactionFees(
  assembled: FeeInspectableTransaction,
): TransactionFeeBreakdown {
  if (!assembled || typeof assembled !== "object") {
    throw new RangeError("assembled transaction must be an object");
  }
  const rawTotal = assembled.built?.fee ?? assembled.totalFeeStroops;
  if (rawTotal === undefined) {
    throw new RangeError("simulated transaction is missing a total transaction fee");
  }
  const totalFeeStroops = parseStroops(rawTotal, "totalFeeStroops");

  const rawResource =
    readSimulationMinResourceFee(assembled.simulation) ??
    readEnvelopeResourceFee(assembled.built) ??
    assembled.resourceFeeStroops ??
    0n;
  const resourceFeeStroops = parseStroops(rawResource, "resourceFeeStroops");

  if (resourceFeeStroops > totalFeeStroops) {
    throw new RangeError(
      `simulated resource fee (${resourceFeeStroops} stroops) exceeds total transaction fee (${totalFeeStroops} stroops)`,
    );
  }
  const classicFeeStroops = totalFeeStroops - resourceFeeStroops;

  return Object.freeze({
    totalFeeStroops,
    classicFeeStroops,
    resourceFeeStroops,
  });
}

/**
 * Compares an extracted fee breakdown against the effective ceiling using
 * exact integer comparisons (`<=` allowed, `>` rejected).
 */
export function evaluateTransactionFeeCeiling(
  fees: TransactionFeeBreakdown,
  options: FeePreflightOptions,
): FeePreflightResult {
  const network = resolveFeeCeilingNetwork(options.networkPassphrase);
  const ceiling = resolveFeeCeiling(options.networkPassphrase, options.feeCeiling);

  const normalizedFees: TransactionFeeBreakdown = Object.freeze({
    totalFeeStroops: parseStroops(fees.totalFeeStroops, "totalFeeStroops"),
    classicFeeStroops: parseStroops(fees.classicFeeStroops, "classicFeeStroops"),
    resourceFeeStroops: parseStroops(fees.resourceFeeStroops, "resourceFeeStroops"),
  });
  if (normalizedFees.classicFeeStroops + normalizedFees.resourceFeeStroops !== normalizedFees.totalFeeStroops) {
    throw new RangeError(
      "classicFeeStroops + resourceFeeStroops must equal totalFeeStroops",
    );
  }

  const violations: FeeCeilingViolation[] = [];

  if (normalizedFees.totalFeeStroops > ceiling.maxTotalFeeStroops) {
    violations.push(
      Object.freeze({
        component: "total",
        actualStroops: normalizedFees.totalFeeStroops,
        ceilingStroops: ceiling.maxTotalFeeStroops,
        excessStroops: normalizedFees.totalFeeStroops - ceiling.maxTotalFeeStroops,
      }),
    );
  }
  if (
    ceiling.maxResourceFeeStroops !== undefined &&
    normalizedFees.resourceFeeStroops > ceiling.maxResourceFeeStroops
  ) {
    violations.push(
      Object.freeze({
        component: "resource",
        actualStroops: normalizedFees.resourceFeeStroops,
        ceilingStroops: ceiling.maxResourceFeeStroops,
        excessStroops: normalizedFees.resourceFeeStroops - ceiling.maxResourceFeeStroops,
      }),
    );
  }
  if (
    ceiling.maxClassicFeeStroops !== undefined &&
    normalizedFees.classicFeeStroops > ceiling.maxClassicFeeStroops
  ) {
    violations.push(
      Object.freeze({
        component: "classic",
        actualStroops: normalizedFees.classicFeeStroops,
        ceilingStroops: ceiling.maxClassicFeeStroops,
        excessStroops: normalizedFees.classicFeeStroops - ceiling.maxClassicFeeStroops,
      }),
    );
  }

  if (violations.length > 0) {
    return Object.freeze({
      allowed: false,
      status: "exceeds_ceiling",
      network,
      fees: normalizedFees,
      ceiling,
      violations: Object.freeze(violations),
    });
  }

  return Object.freeze({
    allowed: true,
    status: "within_ceiling",
    network,
    fees: normalizedFees,
    ceiling,
    headroomStroops: ceiling.maxTotalFeeStroops - normalizedFees.totalFeeStroops,
  });
}

/**
 * Reads the simulated resource fee and total transaction fee from an assembled
 * transaction and returns a typed preflight result before any signer is invoked.
 */
export function preflightTransactionFee(
  assembled: FeeInspectableTransaction,
  options: FeePreflightOptions,
): FeePreflightResult {
  const fees = extractTransactionFees(assembled);
  return evaluateTransactionFeeCeiling(fees, options);
}
