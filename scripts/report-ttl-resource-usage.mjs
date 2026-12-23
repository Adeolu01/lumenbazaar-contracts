import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CONFIGURED_BOUNDS,
  TTL_ALL_OPERATIONS,
  formatTtlReportMarkdown,
  sortTtlRows,
} from "./lib/ttl-resource-budgets.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(repoRoot, "artifacts", "resource-usage");
const jsonPath = join(outDir, "ttl-extension.json");
const mdPath = join(outDir, "ttl-extension.md");
const checkOnly = process.argv.includes("--check");

const sourceCommand =
  "cargo test -p upto-session ttl_resource_usage_ -- --nocapture --test-threads=1";

const output = execFileSync(
  "cargo",
  [
    "test",
    "-p",
    "upto-session",
    "ttl_resource_usage_",
    "--",
    "--nocapture",
    "--test-threads=1",
  ],
  {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  },
);

process.stdout.write(output);

const parsedRows = output
  .split(/\r?\n/)
  .map((line) => line.match(/TTL_RESOURCE_USAGE_JSON (\{.*\})/))
  .filter(Boolean)
  .map((match) => JSON.parse(match[1]));

const rows = sortTtlRows(parsedRows);

if (rows.length !== TTL_ALL_OPERATIONS.length) {
  throw new Error(
    `Expected ${TTL_ALL_OPERATIONS.length} TTL resource rows, received ${rows.length}`,
  );
}

const report = {
  schemaVersion: 1,
  source: sourceCommand,
  note:
    "Deterministic local Soroban SDK native estimates for TTL extension paths at configured bounds; live RPC simulation is required before production fee budgeting.",
  configuredBounds: DEFAULT_CONFIGURED_BOUNDS,
  rows,
};

const jsonContent = `${JSON.stringify(report, null, 2)}\n`;
const mdContent = formatTtlReportMarkdown(report);

if (checkOnly) {
  const existingJson = readFileSync(jsonPath, "utf8");
  const existingMd = readFileSync(mdPath, "utf8");
  if (existingJson !== jsonContent || existingMd !== mdContent) {
    throw new Error(
      "TTL resource usage artifacts are out of date; run node scripts/report-ttl-resource-usage.mjs",
    );
  }
  console.log("TTL resource usage artifacts are up to date and deterministic.");
} else {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(jsonPath, jsonContent, "utf8");
  writeFileSync(mdPath, mdContent, "utf8");
}
