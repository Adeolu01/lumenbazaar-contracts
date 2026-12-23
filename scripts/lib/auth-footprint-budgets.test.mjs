import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  REQUIRED_AUTH_CATEGORIES,
  REQUIRED_AUTH_PATHS,
  buildAuthFootprintThresholds,
  evaluateAuthFootprintBudgets,
} from "./auth-footprint-budgets.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function sampleRows() {
  const specs = [
    ["create_session", "create", 1, 2, 2, 300, 420, "upto-session.create_session(7)->[asset.transfer(3)]"],
    ["settle", "settle", 1, 1, 1, 176, 296, "upto-session.settle(3)"],
    ["cancel", "cancel", 1, 1, 1, 116, 236, "upto-session.cancel(1)"],
    ["recover_expired", "recover", 0, 0, 0, 0, 0, ""],
    ["propose_admin", "administration", 1, 1, 1, 132, 252, "upto-session.propose_admin(2)"],
  ];
  const rows = [];
  for (const [op, category, entries, invocations, depth, acctBytes, ctrBytes, body] of specs) {
    rows.push({
      operation: op,
      category,
      auth_path: "account",
      entry_count: entries,
      invocation_count: invocations,
      max_depth: depth,
      encoded_bytes: acctBytes,
      shape: entries === 0 ? "[]" : `[source_account:${body}]`,
    });
    rows.push({
      operation: op,
      category,
      auth_path: "contract",
      entry_count: entries,
      invocation_count: invocations,
      max_depth: depth,
      encoded_bytes: ctrBytes,
      shape: entries === 0 ? "[]" : `[contract_address:${body}]`,
    });
  }
  return rows;
}

test("buildAuthFootprintThresholds separates account and contract baselines deterministically", () => {
  const rows = sampleRows();
  const first = buildAuthFootprintThresholds({ rows });
  const second = buildAuthFootprintThresholds({ rows: [...rows].reverse() });
  assert.deepEqual(first, second);
  for (const op of Object.keys(first.operations)) {
    for (const path of REQUIRED_AUTH_PATHS) {
      assert.ok(first.operations[op][path]);
    }
  }
  assert.notEqual(
    first.operations.create_session.account.encoded_bytes,
    first.operations.create_session.contract.encoded_bytes,
  );
});

test("evaluateAuthFootprintBudgets accepts a report matching ceilings and shapes", () => {
  const rows = sampleRows();
  const thresholds = buildAuthFootprintThresholds({ rows });
  const { failures, rows: verified } = evaluateAuthFootprintBudgets({
    report: { rows },
    thresholds,
  });
  assert.deepEqual(failures, []);
  assert.equal(verified.length, rows.length);
});

test("regression identifies exact entrypoint and changed authorization shape", () => {
  const rows = sampleRows();
  const thresholds = buildAuthFootprintThresholds({ rows });
  const regressed = sampleRows().map((row) =>
    row.operation === "settle" && row.auth_path === "contract"
      ? {
          ...row,
          invocation_count: 2,
          max_depth: 2,
          encoded_bytes: row.encoded_bytes + 128,
          shape: "[contract_address:upto-session.settle(3)->[asset.transfer(3)]]",
        }
      : row,
  );
  const { failures } = evaluateAuthFootprintBudgets({
    report: { rows: regressed },
    thresholds,
  });
  assert.ok(
    failures.some(
      (failure) =>
        failure.includes("settle (contract)") &&
        failure.includes("authorization shape changed") &&
        failure.includes("asset.transfer(3)"),
    ),
  );
  assert.ok(
    failures.some(
      (failure) =>
        failure.includes("settle (contract).encoded_bytes regressed") &&
        failure.includes("shape="),
    ),
  );
});

test("fails closed when a required category or auth path is missing", () => {
  const rows = sampleRows().filter((row) => row.category !== "administration");
  const thresholds = buildAuthFootprintThresholds({ rows: sampleRows() });
  const { failures } = evaluateAuthFootprintBudgets({
    report: { rows },
    thresholds,
  });
  for (const path of REQUIRED_AUTH_PATHS) {
    assert.ok(
      failures.some(
        (failure) =>
          failure.includes('missing required category "administration"') &&
          failure.includes(path),
      ),
    );
  }
});

test("committed authorization footprint report satisfies committed thresholds across all required categories", () => {
  const report = JSON.parse(
    readFileSync(join(repoRoot, "artifacts", "resource-usage", "auth-footprint.json"), "utf8"),
  );
  const thresholds = JSON.parse(
    readFileSync(
      join(repoRoot, "artifacts", "resource-usage", "auth-footprint-thresholds.json"),
      "utf8",
    ),
  );
  const { failures, rows } = evaluateAuthFootprintBudgets({ report, thresholds });
  assert.deepEqual(failures, []);
  for (const category of REQUIRED_AUTH_CATEGORIES) {
    for (const authPath of REQUIRED_AUTH_PATHS) {
      assert.ok(
        rows.some((row) => row.category === category && row.authPath === authPath),
        `missing committed ${category}/${authPath} baseline`,
      );
    }
  }
});
