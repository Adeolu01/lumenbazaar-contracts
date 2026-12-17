// Authorization footprint regression guardrails.
//
// Soroban authorization trees (entry counts, invocation depth, and XDR-encoded
// SorobanAuthorizationEntry byte sizes) can grow independently of contract CPU
// and storage costs. This module validates measured authorization footprints
// separately for `account` (source-account + optional Ed25519 co-signer) and
// `contract` (SorobanCredentials::Address) authorization paths.

export const REQUIRED_AUTH_PATHS = ["account", "contract"];

export const REQUIRED_AUTH_CATEGORIES = [
  "create",
  "settle",
  "cancel",
  "recover",
  "administration",
];

export const AUTH_FOOTPRINT_NUMERIC_FIELDS = [
  "entry_count",
  "invocation_count",
  "max_depth",
  "encoded_bytes",
];

export function authByteCeiling(value, headroomPercent = 0) {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Expected non-negative numeric baseline, received ${value}`);
  }
  return Math.ceil((value * (100 + headroomPercent)) / 100);
}

export function buildAuthFootprintThresholds({
  rows,
  byteHeadroomPercent = 0,
  reviewedBy = "release-tooling",
  reviewedAt = "2026-12-17",
} = {}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("Expected a non-empty array of authorization footprint rows");
  }
  const sorted = [...rows].sort((left, right) => {
    const opCmp = compareAscii(left.operation, right.operation);
    return opCmp !== 0 ? opCmp : compareAscii(left.auth_path, right.auth_path);
  });

  const operations = {};
  for (const row of sorted) {
    for (const field of AUTH_FOOTPRINT_NUMERIC_FIELDS) {
      if (typeof row[field] !== "number" || row[field] < 0) {
        throw new Error(
          `Row ${row.operation}/${row.auth_path} is missing non-negative numeric field ${field}`,
        );
      }
    }
    if (typeof row.shape !== "string" || row.shape.length === 0) {
      throw new Error(`Row ${row.operation}/${row.auth_path} is missing shape`);
    }
    if (operations[row.operation] === undefined) {
      operations[row.operation] = {
        category: row.category,
      };
    }
    operations[row.operation][row.auth_path] = {
      entry_count: row.entry_count,
      invocation_count: row.invocation_count,
      max_depth: row.max_depth,
      encoded_bytes: authByteCeiling(row.encoded_bytes, byteHeadroomPercent),
      shape: row.shape,
    };
  }

  return {
    schemaVersion: 1,
    reviewedBy,
    reviewedAt,
    byteHeadroomPercent,
    methodology:
      "Separate deterministic SorobanAuthorizationEntry XDR budgets for account (SourceAccount / account co-signer) and contract (SorobanCredentials::Address) paths. Entry counts, invocation counts, depth, and authorization shape are exact; encoded_bytes ceilings enforce strict release budgets.",
    operations,
  };
}

export function evaluateAuthFootprintBudgets({ report, thresholds }) {
  const failures = [];
  if (!Array.isArray(report?.rows)) {
    return {
      failures: ["authorization footprint report does not contain a rows array"],
      rows: [],
    };
  }
  const expectedOps = thresholds?.operations ?? {};
  const measuredMap = new Map();
  const seenCategoriesByPath = new Map(
    REQUIRED_AUTH_PATHS.map((path) => [path, new Set()]),
  );

  for (const row of report.rows) {
    const key = `${row.operation}:${row.auth_path}`;
    if (measuredMap.has(key)) {
      failures.push(`duplicate authorization footprint row for ${row.operation} (${row.auth_path})`);
      continue;
    }
    measuredMap.set(key, row);
    if (seenCategoriesByPath.has(row.auth_path) && typeof row.category === "string") {
      seenCategoriesByPath.get(row.auth_path).add(row.category);
    }
    if (expectedOps[row.operation]?.[row.auth_path] === undefined) {
      failures.push(
        `untracked authorization footprint entry ${row.operation} (${row.auth_path}) with shape ${row.shape}; update reviewed thresholds`,
      );
    }
  }

  for (const authPath of REQUIRED_AUTH_PATHS) {
    const categories = seenCategoriesByPath.get(authPath);
    for (const category of REQUIRED_AUTH_CATEGORIES) {
      if (!categories.has(category)) {
        failures.push(
          `authorization footprint report is missing required category "${category}" for ${authPath} path`,
        );
      }
    }
  }

  const verifiedRows = [];
  for (const [operation, spec] of Object.entries(expectedOps)) {
    for (const authPath of REQUIRED_AUTH_PATHS) {
      const ceiling = spec[authPath];
      if (ceiling === undefined) {
        failures.push(
          `authorization footprint thresholds are missing ${authPath} baseline for ${operation}`,
        );
        continue;
      }
      const observed = measuredMap.get(`${operation}:${authPath}`);
      if (observed === undefined) {
        failures.push(
          `authorization footprint report is missing ${operation} (${authPath})`,
        );
        continue;
      }

      if (observed.shape !== ceiling.shape) {
        failures.push(
          `${operation} (${authPath}) authorization shape changed: expected ${ceiling.shape}, observed ${observed.shape}`,
        );
      }

      for (const field of AUTH_FOOTPRINT_NUMERIC_FIELDS) {
        const value = observed[field];
        const max = ceiling[field];
        if (typeof value !== "number") {
          failures.push(`${operation} (${authPath}).${field} is not measured`);
          continue;
        }
        if (value > max) {
          failures.push(
            `${operation} (${authPath}).${field} regressed: observed ${value} exceeds ceiling ${max} (shape=${observed.shape}, expected_shape=${ceiling.shape})`,
          );
        }
      }

      verifiedRows.push({
        operation,
        category: observed.category,
        authPath,
        entryCount: observed.entry_count,
        invocationCount: observed.invocation_count,
        maxDepth: observed.max_depth,
        encodedBytes: observed.encoded_bytes,
        shape: observed.shape,
      });
    }
  }

  return { failures, rows: verifiedRows };
}

function compareAscii(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
