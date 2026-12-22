import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  FROZEN_SPEC_PATH,
  SpecHashError,
  buildSpecHashRecord,
  extractBindingSpecEntries,
  frozenEntryKeys,
  sdkEntryKeys,
  verifySpecHash,
} from "./lib/binding-spec-hash.mjs";

// Usage: node scripts/verify-binding-spec-hash.mjs [--write] [--json]
//          [--binding <index.ts>] [--frozen <spec.json>] [--record <spec-hash.json>]
//
// Exit codes: 0 verified (or record written), 1 verification failed (hash
// mismatch or binding/frozen spec misalignment), 2 unreadable or malformed input.

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = join(repoRoot, "bindings", "upto-session");
const options = parseArguments(process.argv.slice(2));
const bindingPath = resolve(options.binding ?? join(packageRoot, "src", "index.ts"));
const frozenPath = resolve(options.frozen ?? join(repoRoot, FROZEN_SPEC_PATH));
const recordPath = resolve(options.record ?? join(packageRoot, "spec-hash.json"));

try {
  const entries = extractBindingSpecEntries(readFileSync(bindingPath, "utf8"));
  const frozenBytes = readFileSync(frozenPath);
  const frozenKeys = frozenEntryKeys(parseJson(frozenBytes.toString("utf8"), "frozen spec"));
  if (options.write) {
    const record = buildSpecHashRecord({ entries, frozenBytes, frozenKeys });
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    report(options, { ok: true, wrote: recordPath, record });
  } else {
    const record = parseJson(readFileSync(recordPath, "utf8"), "spec hash record");
    const bindingKeys = sdkEntryKeys(await decodeEntries(entries));
    const failures = verifySpecHash({ record, entries, bindingKeys, frozenBytes, frozenKeys });
    report(options, { ok: failures.length === 0, failures });
    process.exitCode = failures.length === 0 ? 0 : failures[0].code === "record_malformed" ? 2 : 1;
  }
} catch (error) {
  const message = error instanceof SpecHashError ? `${error.code}: ${error.message}` : String(error.message ?? error);
  console.error(`binding spec hash: ${message}`);
  process.exitCode = 2;
}

async function decodeEntries(entries) {
  const requireFromPackage = createRequire(join(packageRoot, "package.json"));
  const sdk = await import(pathToFileURL(requireFromPackage.resolve("@stellar/stellar-sdk/contract")).href);
  return new sdk.Spec(entries).entries;
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new SpecHashError(label === "frozen spec" ? "frozen_spec_malformed" : "record_malformed", `${label} is not valid JSON`);
  }
}

function report(opts, result) {
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(result.wrote ? `wrote ${result.wrote}` : "binding spec hash verified");
  } else {
    for (const failure of result.failures) {
      console.error(`binding spec hash: ${failure.code}: ${failure.message}`);
      for (const key of failure.missingFromBinding ?? []) console.error(`  missing from binding: ${key}`);
      for (const key of failure.extraInBinding ?? []) console.error(`  not in frozen spec:   ${key}`);
    }
  }
}

function parseArguments(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--write" || argument === "--json") {
      parsed[argument.slice(2)] = true;
    } else if (["--binding", "--frozen", "--record"].includes(argument) && index + 1 < argv.length) {
      parsed[argument.slice(2)] = argv[(index += 1)];
    } else {
      console.error(`binding spec hash: unknown or incomplete argument: ${argument}`);
      process.exit(2);
    }
  }
  return parsed;
}
