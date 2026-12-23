import { join } from "node:path";
import {
  buildReleaseIndex,
  defaultReleaseIndexSpecs,
  verifyReleaseIndex,
  writeReleaseIndex,
} from "./lib/release-index.mjs";
import { repoRoot } from "./lib/stellar-cli.mjs";

const skipWasm = process.argv.includes("--skip-wasm");
const outPath = join(repoRoot, "artifacts", "audit-readiness", "release-index.json");
const specs = defaultReleaseIndexSpecs({ includeWasm: !skipWasm });
const index = buildReleaseIndex({ repoRoot, specs });

verifyReleaseIndex(index, repoRoot, {
  requiredRoles: skipWasm
    ? ["spec", "bindings", "manifest", "provenance", "security-evidence"]
    : undefined,
});
writeReleaseIndex(outPath, index);
console.log(`wrote release artifact index with ${index.artifacts.length} entries to ${outPath}`);
