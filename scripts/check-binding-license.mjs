// Fails when a generated binding source lacks the workspace SPDX license header.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findLicenseViolations, readWorkspaceLicense } from "./lib/binding-license.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const violations = findLicenseViolations(
  join(repoRoot, "bindings", "upto-session"),
  readWorkspaceLicense(repoRoot),
);

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}
console.log("Binding source license check passed.");
