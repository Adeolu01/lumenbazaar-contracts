import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMPUTE_FIELDS,
  STORAGE_FIELDS,
  evaluateBudgets,
} from "./lib/resource-budgets.mjs";
import {
  AUTH_FOOTPRINT_NUMERIC_FIELDS,
  evaluateAuthFootprintBudgets,
} from "./lib/auth-footprint-budgets.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = join(repoRoot, "artifacts", "resource-usage", "upto-session.json");
const thresholdsPath = join(repoRoot, "artifacts", "resource-usage", "thresholds.json");
const authReportPath = join(repoRoot, "artifacts", "resource-usage", "auth-footprint.json");
const authThresholdsPath = join(
  repoRoot,
  "artifacts",
  "resource-usage",
  "auth-footprint-thresholds.json",
);

for (const [label, path] of [
  ["resource report", reportPath],
  ["thresholds", thresholdsPath],
  ["authorization footprint report", authReportPath],
  ["authorization footprint thresholds", authThresholdsPath],
]) {
  if (!existsSync(path)) {
    throw new Error(
      `Missing ${label} at ${relative(repoRoot, path)}; run scripts/report-resource-usage.mjs first.`,
    );
  }
}

const report = JSON.parse(readFileSync(reportPath, "utf8"));
const thresholds = JSON.parse(readFileSync(thresholdsPath, "utf8"));
const { failures, rows } = evaluateBudgets({ report, thresholds });

const authReport = JSON.parse(readFileSync(authReportPath, "utf8"));
const authThresholds = JSON.parse(readFileSync(authThresholdsPath, "utf8"));
const authResult = evaluateAuthFootprintBudgets({
  report: authReport,
  thresholds: authThresholds,
});

console.log("compute fields: " + COMPUTE_FIELDS.join(", "));
console.log("storage fields: " + STORAGE_FIELDS.join(", "));
console.log("auth footprint fields: " + AUTH_FOOTPRINT_NUMERIC_FIELDS.join(", "));
for (const row of rows) {
  console.log(
    `${row.operation}: storage_rent_ledger_bytes=${row.storageLedgerBytes} storage_rent_bumps=${row.storageRentBumps}`,
  );
}

const allFailures = [...failures, ...authResult.failures];
if (allFailures.length > 0) {
  for (const failure of allFailures) {
    console.error(`resource budget check failed: ${failure}`);
  }
  process.exitCode = 1;
} else {
  console.log(
    `resource and rent budgets verified for ${rows.length} lifecycle method(s)`,
  );
  console.log(
    `authorization footprint budgets verified for ${authResult.rows.length} entrypoint path(s)`,
  );
}
