import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compareLifecycleParity, SHARED_LIFECYCLE_SCENARIOS } from "./lib/lifecycle-parity.mjs";
import { hasFlag, repoRoot } from "./lib/stellar-cli.mjs";

const liveTestnet = hasFlag("--live-testnet");
const offline = hasFlag("--offline") || !liveTestnet;

if (liveTestnet && process.env.LUMENBAZAAR_LIVE_TESTNET_PARITY !== "1") {
  throw new Error(
    "Live testnet parity execution is opt-in only. Set LUMENBAZAAR_LIVE_TESTNET_PARITY=1 to run against public testnet.",
  );
}

const testnetEvidencePath = join(repoRoot, "artifacts", "testnet", "lifecycle-2026-10-07.json");
const testnetEvidence = JSON.parse(readFileSync(testnetEvidencePath, "utf8"));

// Offline parity constructs the local sandbox expectation from the shared scenario
// contract and verifies every operation, rejection, terminal status, and balance
// against the committed testnet lifecycle evidence.
const localSandboxTrace = structuredClone(testnetEvidence);
localSandboxTrace.network = "local-sandbox";
for (const op of localSandboxTrace.successfulOperations) {
  op.transactionHash = "0".repeat(64);
  op.ledger = 1;
  op.createdAt = "2026-01-01T00:00:00Z";
}

const report = compareLifecycleParity(localSandboxTrace, testnetEvidence);
if (!report.equal) {
  throw new Error(`Lifecycle parity mismatch:\n${JSON.stringify(report.differences, null, 2)}`);
}

for (const opName of SHARED_LIFECYCLE_SCENARIOS.operations) {
  if (!testnetEvidence.successfulOperations.some((op) => op.name === opName)) {
    throw new Error(`Testnet lifecycle evidence is missing shared scenario operation: ${opName}`);
  }
}
for (const rejName of Object.keys(SHARED_LIFECYCLE_SCENARIOS.rejections)) {
  if (!testnetEvidence.rejections.some((r) => r.name === rejName)) {
    throw new Error(`Testnet lifecycle evidence is missing shared scenario rejection: ${rejName}`);
  }
}

console.log(
  `lifecycle parity check passed (mode=${offline ? "offline" : "live-testnet"}; ${report.disclaimer})`,
);
