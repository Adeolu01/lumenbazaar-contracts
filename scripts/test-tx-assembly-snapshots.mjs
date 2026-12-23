import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildAllMutationSnapshots } from "./generate-tx-snapshots.mjs";
import { diffSemanticSnapshots } from "./lib/tx-assembly-snapshot.mjs";

const repoRoot = join(fileURLToPath(import.meta.url), "..", "..");
const snapshotPath = join(
  repoRoot,
  "bindings",
  "upto-session",
  "test-vectors",
  "tx-assembly-snapshots.json",
);
const committed = JSON.parse(readFileSync(snapshotPath, "utf8"));
const current = buildAllMutationSnapshots();

const diffs = diffSemanticSnapshots(committed, current);
if (diffs.length > 0) {
  throw new Error(`Transaction assembly snapshot drift detected:\n${diffs.join("\n")}`);
}

// Verify normalization does NOT mask operation, auth, footprint, or timebound changes
const authDrift = structuredClone(current);
authDrift.mutations.settle.semantic.operations[0].auth.push("AAAA");
assert.ok(diffSemanticSnapshots(committed, authDrift).length > 0);

const opDrift = structuredClone(current);
opDrift.mutations.settle.semantic.operations[0].functionName = "cancel";
assert.ok(diffSemanticSnapshots(committed, opDrift).length > 0);

const footprintDrift = structuredClone(current);
footprintDrift.mutations.settle.semantic.footprint.readWrite.push("AAAA");
assert.ok(diffSemanticSnapshots(committed, footprintDrift).length > 0);

const timeboundDrift = structuredClone(current);
timeboundDrift.mutations.settle.semantic.timebounds.maxTime = "999";
assert.ok(diffSemanticSnapshots(committed, timeboundDrift).length > 0);

console.log(
  `verified ${Object.keys(committed.mutations).length} transaction assembly snapshots (SDK ${committed.sdkVersion}, interface v${committed.interfaceVersion})`,
);
