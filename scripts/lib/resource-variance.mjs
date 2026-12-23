import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const VARIANCE_THRESHOLDS = JSON.parse(
  readFileSync(join(repoRoot, "artifacts", "resource-usage", "variance-thresholds.v1.json"), "utf8"),
);

export class MissingObservedEvidenceError extends Error {}
export class UnknownEntrypointError extends Error {}

const METRICS = [
  ["cpu", "maxCpuIncreaseBps"],
  ["memory", "maxMemoryIncreaseBps"],
  ["reads", "maxReadsIncreaseBps"],
  ["writes", "maxWritesIncreaseBps"],
  ["fee", "maxFeeIncreaseBps"],
];

function parseNonNegativeInt(value, label) {
  if (value === null || value === undefined) {
    throw new MissingObservedEvidenceError(`Missing required resource metric "${label}"`);
  }
  const big = BigInt(value);
  if (big < 0n) {
    throw new RangeError(`Resource metric "${label}" must be non-negative`);
  }
  return big;
}

/**
 * Computes integer basis-point variance: ((observed - simulated) * 10_000) / simulated.
 * Negative values indicate observed usage was below the simulation estimate.
 */
export function computeIntegerVarianceBps(simulated, observed, metricName) {
  const sim = parseNonNegativeInt(simulated, `simulated.${metricName}`);
  const obs = parseNonNegativeInt(observed, `observed.${metricName}`);
  if (sim === 0n) {
    return obs === 0n ? 0n : 100_000n;
  }
  return ((obs - sim) * 10_000n) / sim;
}

export function evaluateResourceVariance({
  entrypoint,
  simulated,
  observed,
  thresholds = VARIANCE_THRESHOLDS,
}) {
  const policy = thresholds.entrypoints?.[entrypoint];
  if (!policy) {
    throw new UnknownEntrypointError(`No resource variance policy for entrypoint "${entrypoint}"`);
  }
  if (!observed || typeof observed !== "object") {
    throw new MissingObservedEvidenceError(
      `Observed resource evidence is required for "${entrypoint}"`,
    );
  }
  if (!simulated || typeof simulated !== "object") {
    throw new MissingObservedEvidenceError(
      `Simulated resource estimate is required for "${entrypoint}"`,
    );
  }

  const deltasBps = {};
  const breaches = [];

  for (const [metric, thresholdKey] of METRICS) {
    const deltaBps = computeIntegerVarianceBps(simulated[metric], observed[metric], metric);
    const maxAllowedBps = BigInt(policy[thresholdKey]);
    deltasBps[metric] = deltaBps.toString();
    if (deltaBps > maxAllowedBps) {
      breaches.push({
        metric,
        deltaBps: deltaBps.toString(),
        maxAllowedBps: maxAllowedBps.toString(),
      });
    }
  }

  return {
    policyVersion: thresholds.policyVersion,
    entrypoint,
    passed: breaches.length === 0,
    deltasBps,
    breaches,
  };
}
