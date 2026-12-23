import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REQUIRED_RELEASE_ROLES, verifyReleaseIndex } from "./lib/release-index.mjs";
import { repoRoot } from "./lib/stellar-cli.mjs";

const indexPath = join(repoRoot, "artifacts", "audit-readiness", "release-index.json");
if (!existsSync(indexPath)) {
  throw new Error("Missing artifacts/audit-readiness/release-index.json; run node scripts/generate-release-index.mjs.");
}

const skipWasm = process.argv.includes("--skip-wasm");
const index = JSON.parse(readFileSync(indexPath, "utf8"));
if (skipWasm) {
  index.artifacts = index.artifacts.filter((a) => a.logicalRole !== "wasm");
}

verifyReleaseIndex(index, repoRoot, {
  requiredRoles: skipWasm
    ? REQUIRED_RELEASE_ROLES.filter((role) => role !== "wasm")
    : REQUIRED_RELEASE_ROLES,
});
console.log(`verified ${index.artifacts.length} content-addressed release artifacts.`);
