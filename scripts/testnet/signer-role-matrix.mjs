#!/usr/bin/env node
// Read-only: never invokes the Stellar CLI, contacts the network or writes files.
// --dry-run is accepted for parity with the other testnet scripts.
import { basename, join, resolve } from "node:path";
import { manifestPathFrom, parseOptions, readJsonFile, readReceiptDirectory } from "../lib/manifest-cli.mjs";
import { buildSignerRoleMatrix } from "../lib/signer-role-matrix.mjs";
import { repoRoot } from "../lib/stellar-cli.mjs";

try {
  const options = parseOptions(process.argv.slice(2), {
    values: ["--manifest", "--receipts"],
    flags: ["--require-receipts", "--dry-run"],
  });
  const path = manifestPathFrom(options["--manifest"]);
  const receipts = readReceiptDirectory(
    options["--receipts"]
      ? resolve(repoRoot, options["--receipts"])
      : join(repoRoot, "deployments", "receipts", "testnet"),
  );
  const matrix = buildSignerRoleMatrix(readJsonFile(path), {
    receipts,
    requireReceipts: Boolean(options["--require-receipts"]),
  });
  console.log(JSON.stringify({ manifest: basename(path), ...matrix }, null, 2));
  process.exit(matrix.status === "failed" ? 1 : 0);
} catch (error) {
  console.error(`REFUSED: ${error.message}`);
  process.exit(2);
}
