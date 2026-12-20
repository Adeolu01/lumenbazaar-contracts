// TTL extension resource and rent regression guardrails.
//
// Measures CPU instructions, memory, ledger footprint, TTL rent bumps, and
// estimated fees for every `upto-session` TTL extension path at configured
// bounds, keeping single-entry and batch paths under separate thresholds and
// requiring coverage of the maximum supported batch size.

import {
  BUDGET_FIELDS,
  COMPUTE_FIELDS,
  STORAGE_FIELDS,
  budgetCeiling,
} from "./resource-budgets.mjs";

export { BUDGET_FIELDS, COMPUTE_FIELDS, STORAGE_FIELDS, budgetCeiling };

export const MAX_SUPPORTED_TTL_BATCH_SIZE = 8;

export const TTL_SINGLE_OPERATIONS = [
  "extend_instance_ttl_at_threshold",
  "extend_ttl_single_above_threshold",
  "extend_ttl_single_at_threshold",
];

export const TTL_BATCH_OPERATIONS = [
  "extend_ttl_batch_max_recovery",
  "extend_ttl_batch_single_recovery",
];

export const TTL_ALL_OPERATIONS = [
  ...TTL_SINGLE_OPERATIONS,
  ...TTL_BATCH_OPERATIONS,
].sort();

export const DEFAULT_CONFIGURED_BOUNDS = {
  defaultTtlThreshold: 100000,
  ttlExtensionAmount: 1000000,
  maxCommitmentIndexSessions: 8,
  maxSupportedAssets: 16,
  maxRecoveryBatchSize: MAX_SUPPORTED_TTL_BATCH_SIZE,
};

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortTtlRows(rows) {
  return [...rows].sort((a, b) => compareAscii(a.operation, b.operation));
}

export function buildTtlThresholds({
  rows,
  headroomPercent = 25,
  maxSupportedBatchSize = MAX_SUPPORTED_TTL_BATCH_SIZE,
  configuredBounds = DEFAULT_CONFIGURED_BOUNDS,
  reviewedBy = "release-tooling",
  reviewedAt = "2026-12-20",
} = {}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("Expected a non-empty array of TTL resource rows");
  }

  const single = {};
  const batch = {};
  let coversMaxBatch = false;

  for (const row of sortTtlRows(rows)) {
    if (row.path_kind !== "single" && row.path_kind !== "batch") {
      throw new Error(
        `TTL row ${row.operation} has invalid path_kind ${JSON.stringify(row.path_kind)}`,
      );
    }
    if (!Number.isInteger(row.batch_size) || row.batch_size < 1) {
      throw new Error(
        `TTL row ${row.operation} has invalid batch_size ${JSON.stringify(row.batch_size)}`,
      );
    }

    const ceiling = {};
    for (const field of BUDGET_FIELDS) {
      if (typeof row[field] !== "number") {
        throw new Error(`TTL baseline row ${row.operation} is missing numeric field ${field}`);
      }
      ceiling[field] = budgetCeiling(row[field], headroomPercent);
    }

    if (row.path_kind === "single") {
      single[row.operation] = ceiling;
    } else {
      batch[row.operation] = ceiling;
      if (row.batch_size === maxSupportedBatchSize) {
        coversMaxBatch = true;
      }
    }
  }

  if (!coversMaxBatch) {
    throw new Error(
      `TTL baseline rows must include a batch path covering maxSupportedBatchSize=${maxSupportedBatchSize}`,
    );
  }

  return {
    schemaVersion: 1,
    reviewedBy,
    reviewedAt,
    headroomPercent,
    maxSupportedBatchSize,
    configuredBounds,
    methodology:
      "Separate single and batch TTL extension ceilings derived from deterministic pinned-toolchain native measurements plus headroom. Zero ceilings must remain zero. Update only with a reviewed measurement.",
    thresholds: {
      single,
      batch,
    },
  };
}

export function evaluateTtlBudgets({ report, thresholds }) {
  const failures = [];
  if (!Array.isArray(report?.rows)) {
    return {
      failures: ["TTL resource report does not contain a rows array"],
      singleRows: [],
      batchRows: [],
      rows: [],
    };
  }

  const singleThresholds = thresholds?.thresholds?.single;
  const batchThresholds = thresholds?.thresholds?.batch;
  const maxSupportedBatchSize =
    thresholds?.maxSupportedBatchSize ?? MAX_SUPPORTED_TTL_BATCH_SIZE;

  if (!singleThresholds || typeof singleThresholds !== "object") {
    failures.push("TTL thresholds missing separate thresholds.single section");
  }
  if (!batchThresholds || typeof batchThresholds !== "object") {
    failures.push("TTL thresholds missing separate thresholds.batch section");
  }
  if (failures.length > 0) {
    return { failures, singleRows: [], batchRows: [], rows: [] };
  }

  for (const operation of Object.keys(singleThresholds)) {
    if (Object.hasOwn(batchThresholds, operation)) {
      failures.push(
        `TTL operation ${operation} appears in both single and batch thresholds; paths must have separate thresholds`,
      );
    }
  }

  const measured = new Map();
  for (const row of report.rows) {
    if (measured.has(row.operation)) {
      failures.push(`TTL resource report contains duplicate operation ${row.operation}`);
      continue;
    }
    measured.set(row.operation, row);
  }

  for (const operation of TTL_SINGLE_OPERATIONS) {
    if (!measured.has(operation)) {
      failures.push(`TTL resource report is missing single path ${operation}`);
    }
    if (singleThresholds[operation] === undefined) {
      failures.push(`TTL thresholds define no single ceiling for ${operation}`);
    }
  }

  for (const operation of TTL_BATCH_OPERATIONS) {
    if (!measured.has(operation)) {
      failures.push(`TTL resource report is missing batch path ${operation}`);
    }
    if (batchThresholds[operation] === undefined) {
      failures.push(`TTL thresholds define no batch ceiling for ${operation}`);
    }
  }

  const singleRows = [];
  const batchRows = [];
  let maxBatchCovered = false;

  const evaluateBucket = (expectedMap, expectedKind, targetList) => {
    for (const [operation, ceiling] of Object.entries(expectedMap)) {
      const row = measured.get(operation);
      if (row === undefined) {
        failures.push(`TTL resource report is missing ${expectedKind} operation ${operation}`);
        continue;
      }
      if (row.path_kind !== expectedKind) {
        failures.push(
          `${operation} has path_kind=${JSON.stringify(row.path_kind)}, expected ${expectedKind}`,
        );
      }
      if (!Number.isInteger(row.batch_size) || row.batch_size < 1) {
        failures.push(`${operation} has invalid batch_size ${JSON.stringify(row.batch_size)}`);
      } else if (expectedKind === "single" && row.batch_size !== 1) {
        failures.push(`single path ${operation} must have batch_size=1, observed ${row.batch_size}`);
      } else if (expectedKind === "batch" && row.batch_size === maxSupportedBatchSize) {
        maxBatchCovered = true;
      }

      const compute = {};
      const storage = {};
      for (const field of COMPUTE_FIELDS) {
        compute[field] = row[field];
      }
      for (const field of STORAGE_FIELDS) {
        storage[field] = row[field];
      }
      for (const [field, max] of Object.entries(ceiling)) {
        const observed = row[field];
        if (typeof observed !== "number") {
          failures.push(`${operation}.${field} is not measured in the TTL resource report`);
          continue;
        }
        if (observed > max) {
          failures.push(
            `${expectedKind} path ${operation}.${field} regressed: observed ${observed} exceeds ceiling ${max}`,
          );
        }
      }

      targetList.push({
        operation,
        pathKind: expectedKind,
        batchSize: row.batch_size,
        configuredBound: row.configured_bound ?? "",
        compute,
        storage,
        storageLedgerBytes:
          (row.persistent_rent_ledger_bytes ?? 0) + (row.temporary_rent_ledger_bytes ?? 0),
        storageRentBumps:
          (row.persistent_entry_rent_bumps ?? 0) + (row.temporary_entry_rent_bumps ?? 0),
      });
    }
  };

  evaluateBucket(singleThresholds, "single", singleRows);
  evaluateBucket(batchThresholds, "batch", batchRows);

  const maxBatchRow = measured.get("extend_ttl_batch_max_recovery");
  if (maxBatchRow && maxBatchRow.batch_size !== maxSupportedBatchSize) {
    failures.push(
      `extend_ttl_batch_max_recovery must cover maxSupportedBatchSize=${maxSupportedBatchSize}, observed batch_size=${maxBatchRow.batch_size}`,
    );
  }
  if (!maxBatchCovered) {
    failures.push(
      `TTL resource report does not cover maximum supported batch size ${maxSupportedBatchSize}`,
    );
  }

  return {
    failures,
    singleRows,
    batchRows,
    rows: [...singleRows, ...batchRows],
  };
}

function formatTable(rows) {
  return [
    "| Operation | Batch size | Configured bound | Instructions | Memory bytes | Disk reads | Memory reads | Writes | Disk read bytes | Write bytes | Event bytes | Persistent rent bytes | Persistent bumps | Temp rent bytes | Temp bumps | Estimated fee stroops |",
    "| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...rows.map(
      (row) =>
        `| ${row.operation} | ${row.batch_size} | ${row.configured_bound} | ${row.instructions} | ${row.mem_bytes} | ${row.disk_read_entries} | ${row.memory_read_entries} | ${row.write_entries} | ${row.disk_read_bytes} | ${row.write_bytes} | ${row.contract_events_size_bytes} | ${row.persistent_rent_ledger_bytes} | ${row.persistent_entry_rent_bumps} | ${row.temporary_rent_ledger_bytes} | ${row.temporary_entry_rent_bumps} | ${row.estimated_fee_stroops} |`,
    ),
  ].join("\n");
}

export function formatTtlReportMarkdown(report) {
  const sorted = sortTtlRows(report.rows ?? []);
  const singleRows = sorted.filter((row) => row.path_kind === "single");
  const batchRows = sorted.filter((row) => row.path_kind === "batch");

  return `# Upto Session TTL Extension Resource Usage

Generated by \`node scripts/report-ttl-resource-usage.mjs\`.

These are deterministic local Soroban SDK native estimates for TTL extension paths at configured bounds. Single and batch paths are tracked under separate thresholds in \`artifacts/resource-usage/ttl-extension-thresholds.json\`. They are intended for regression tracking and do not replace live RPC simulation before production fee budgeting.

## Single Paths

${formatTable(singleRows)}

## Batch Paths

${formatTable(batchRows)}
`;
}
