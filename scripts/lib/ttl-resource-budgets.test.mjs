import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUDGET_FIELDS,
  MAX_SUPPORTED_TTL_BATCH_SIZE,
  TTL_BATCH_OPERATIONS,
  TTL_SINGLE_OPERATIONS,
  buildTtlThresholds,
  evaluateTtlBudgets,
  formatTtlReportMarkdown,
} from "./ttl-resource-budgets.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function ttlRow(operation, pathKind, batchSize, overrides = {}) {
  const row = {
    operation,
    path_kind: pathKind,
    batch_size: batchSize,
    configured_bound: `bound:${operation}`,
  };
  for (const field of BUDGET_FIELDS) {
    row[field] = 100;
  }
  return { ...row, ...overrides };
}

function fullTtlReport(overrides = {}) {
  const rows = [
    ...TTL_SINGLE_OPERATIONS.map((operation) =>
      ttlRow(operation, "single", 1, overrides[operation]),
    ),
    ...TTL_BATCH_OPERATIONS.map((operation) =>
      ttlRow(
        operation,
        "batch",
        operation === "extend_ttl_batch_max_recovery" ? MAX_SUPPORTED_TTL_BATCH_SIZE : 1,
        overrides[operation],
      ),
    ),
  ];
  return { schemaVersion: 1, rows };
}

test("buildTtlThresholds creates separate single and batch threshold sections", () => {
  const report = fullTtlReport();
  const thresholds = buildTtlThresholds({ rows: report.rows });

  assert.deepEqual(Object.keys(thresholds.thresholds.single), [...TTL_SINGLE_OPERATIONS].sort());
  assert.deepEqual(Object.keys(thresholds.thresholds.batch), [...TTL_BATCH_OPERATIONS].sort());
  assert.equal(thresholds.maxSupportedBatchSize, MAX_SUPPORTED_TTL_BATCH_SIZE);
  for (const operation of TTL_SINGLE_OPERATIONS) {
    assert.equal(thresholds.thresholds.batch[operation], undefined);
  }
  for (const operation of TTL_BATCH_OPERATIONS) {
    assert.equal(thresholds.thresholds.single[operation], undefined);
  }
});

test("evaluateTtlBudgets accepts a valid report within single and batch ceilings", () => {
  const report = fullTtlReport();
  const thresholds = buildTtlThresholds({ rows: report.rows });
  const { failures, singleRows, batchRows } = evaluateTtlBudgets({ report, thresholds });

  assert.deepEqual(failures, []);
  assert.equal(singleRows.length, TTL_SINGLE_OPERATIONS.length);
  assert.equal(batchRows.length, TTL_BATCH_OPERATIONS.length);
});

test("evaluateTtlBudgets fails closed on single-path CPU or memory regression", () => {
  const baseline = fullTtlReport();
  const thresholds = buildTtlThresholds({ rows: baseline.rows });
  const regressed = fullTtlReport({
    extend_ttl_single_at_threshold: { instructions: 500 },
  });
  const { failures } = evaluateTtlBudgets({ report: regressed, thresholds });

  assert.ok(
    failures.some(
      (failure) =>
        failure.includes("single path extend_ttl_single_at_threshold.instructions") &&
        failure.includes("regressed"),
    ),
  );
});

test("evaluateTtlBudgets fails closed on batch-path rent regression", () => {
  const baseline = fullTtlReport();
  const thresholds = buildTtlThresholds({ rows: baseline.rows });
  const regressed = fullTtlReport({
    extend_ttl_batch_max_recovery: { persistent_rent_ledger_bytes: 5000 },
  });
  const { failures } = evaluateTtlBudgets({ report: regressed, thresholds });

  assert.ok(
    failures.some(
      (failure) =>
        failure.includes("batch path extend_ttl_batch_max_recovery.persistent_rent_ledger_bytes") &&
        failure.includes("regressed"),
    ),
  );
});

test("evaluateTtlBudgets fails closed when zero-ceiling field becomes non-zero", () => {
  const baseline = fullTtlReport({
    extend_ttl_single_above_threshold: { persistent_entry_rent_bumps: 0 },
  });
  const thresholds = buildTtlThresholds({ rows: baseline.rows });
  const regressed = fullTtlReport({
    extend_ttl_single_above_threshold: { persistent_entry_rent_bumps: 1 },
  });
  const { failures } = evaluateTtlBudgets({ report: regressed, thresholds });

  assert.ok(
    failures.some((failure) =>
      failure.includes("extend_ttl_single_above_threshold.persistent_entry_rent_bumps"),
    ),
  );
});

test("evaluateTtlBudgets fails closed when maximum supported batch size is not covered", () => {
  const baseline = fullTtlReport();
  const thresholds = buildTtlThresholds({ rows: baseline.rows });
  const underCovered = fullTtlReport({
    extend_ttl_batch_max_recovery: { batch_size: MAX_SUPPORTED_TTL_BATCH_SIZE - 1 },
  });
  const { failures } = evaluateTtlBudgets({ report: underCovered, thresholds });

  assert.ok(failures.some((failure) => failure.includes("maxSupportedBatchSize")));
});

test("evaluateTtlBudgets fails closed when single and batch thresholds overlap", () => {
  const report = fullTtlReport();
  const thresholds = buildTtlThresholds({ rows: report.rows });
  thresholds.thresholds.batch.extend_ttl_single_at_threshold =
    thresholds.thresholds.single.extend_ttl_single_at_threshold;
  const { failures } = evaluateTtlBudgets({ report, thresholds });

  assert.ok(failures.some((failure) => failure.includes("both single and batch thresholds")));
});

test("formatTtlReportMarkdown is deterministic regardless of input row order", () => {
  const reportA = fullTtlReport();
  const reportB = { schemaVersion: 1, rows: [...reportA.rows].reverse() };

  const mdA = formatTtlReportMarkdown(reportA);
  const mdB = formatTtlReportMarkdown(reportB);
  assert.equal(mdA, mdB);
  assert.ok(mdA.includes("## Single Paths"));
  assert.ok(mdA.includes("## Batch Paths"));
});

test("committed TTL extension report satisfies committed thresholds", () => {
  const report = JSON.parse(
    readFileSync(join(repoRoot, "artifacts", "resource-usage", "ttl-extension.json"), "utf8"),
  );
  const thresholds = JSON.parse(
    readFileSync(
      join(repoRoot, "artifacts", "resource-usage", "ttl-extension-thresholds.json"),
      "utf8",
    ),
  );
  const { failures } = evaluateTtlBudgets({ report, thresholds });
  assert.deepEqual(failures, []);
});
