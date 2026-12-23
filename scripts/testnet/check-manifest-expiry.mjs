#!/usr/bin/env node
// Read-only: never invokes the Stellar CLI, contacts the network or writes files.
// --dry-run is accepted for parity with the other testnet scripts.
import { basename } from "node:path";
import { manifestPathFrom, parseOptions, readJsonFile } from "../lib/manifest-cli.mjs";
import { evaluateManifestExpiry } from "../lib/manifest-expiry.mjs";

try {
  const options = parseOptions(process.argv.slice(2), {
    values: ["--manifest", "--as-of", "--max-age-days"],
    flags: ["--dry-run"],
  });
  const path = manifestPathFrom(options["--manifest"]);
  const maxAge = options["--max-age-days"];
  const report = evaluateManifestExpiry(readJsonFile(path), {
    asOf: options["--as-of"] ?? new Date().toISOString(),
    maxAgeDays: maxAge === undefined ? undefined : /^[0-9]+$/.test(maxAge) ? Number(maxAge) : NaN,
  });
  console.log(JSON.stringify({ manifest: basename(path), ...report }, null, 2));
  process.exit(report.status === "valid" ? 0 : 1);
} catch (error) {
  console.error(`REFUSED: ${error.message}`);
  process.exit(2);
}
