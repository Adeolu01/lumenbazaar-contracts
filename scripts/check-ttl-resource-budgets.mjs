import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMPUTE_FIELDS,
  STORAGE_FIELDS,
  evaluateTtlBudgets,
} from "./lib/ttl-resource-budgets.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = join(repoRoot, "artifacts", "resource-usage", "ttl-extension.json");
const thresholdsPath = join(
  repoRoot,
  "artifacts",
  "resource-usage",
  "ttl-extension-thresholds.json",
);

for (const [label, path] of [
  ["TTL resource report", reportPath],
  ["TTL thresholds", thresholdsPath],
]) {
  if (!existsSync(path)) {
    throw new Error(
      `Missing ${label} at ${relative(repoRoot, path)}; run scripts/report-ttl-resource-usage.mjs first.`,
    );
  }
}

const report = JSON.parse(readFileSync(reportPath, "utf8"));
const thresholds = JSON.parse(readFileSync(thresholdsPath, "utf8"));
const { failures, singleRows, batchRows } = evaluateTtlBudgets({ report, thresholds });

console.log("compute fields: " + COMPUTE_FIELDS.join(", "));
console.log("storage fields: " + STORAGE_FIELDS.join(", "));
for (const row of [...singleRows, ...batchRows]) {
  console.log(
    `[${row.pathKind}] ${row.operation} (batch_size=${row.batchSize}): instructions=${row.compute.instructions} mem_bytes=${row.compute.mem_bytes} storage_rent_ledger_bytes=${row.storageLedgerBytes} storage_rent_bumps=${row.storageRentBumps}`,
  );
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`TTL resource budget check failed: ${failure}`);
  }
  process.exitCode = 1;
} else {
  console.log(
    `TTL extension resource budgets verified for ${singleRows.length} single path(s) and ${batchRows.length} batch path(s) (max batch=${thresholds.maxSupportedBatchSize})`,
  );
}
