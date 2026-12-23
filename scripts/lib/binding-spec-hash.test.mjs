import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  SpecHashError,
  buildSpecHashRecord,
  compareEntryKeys,
  computeBindingSpecHash,
  extractBindingSpecEntries,
  frozenEntryKeys,
  sdkEntryKeys,
  textSha256Hex,
  verifySpecHash,
} from "./binding-spec-hash.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const A = Buffer.from("entry-a").toString("base64");
const B = Buffer.from("entry-b").toString("base64");
const C = Buffer.from("entry-c").toString("base64");

const bindingSource = (entries) =>
  `const spec = new ContractSpec([\n${entries.map((entry) => `  ${JSON.stringify(entry)}`).join(",\n")}\n]);`;

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof SpecHashError, `unexpected error: ${error}`);
    return error.code;
  }
  return null;
}

test("extracts sorted canonical entries", () => {
  assert.deepEqual(extractBindingSpecEntries(bindingSource([A, B, C])), [A, B, C]);
});

test("rejects a missing, empty, malformed, duplicate, or unsorted spec array", () => {
  assert.equal(codeOf(() => extractBindingSpecEntries("export const x = 1;")), "binding_spec_missing");
  assert.equal(codeOf(() => extractBindingSpecEntries("new ContractSpec([])")), "binding_spec_malformed");
  assert.equal(codeOf(() => extractBindingSpecEntries(`new ContractSpec([${JSON.stringify(A)}, 42])`)), "binding_spec_malformed");
  assert.equal(codeOf(() => extractBindingSpecEntries(bindingSource(["YQ"]))), "binding_spec_malformed");
  assert.equal(codeOf(() => extractBindingSpecEntries(bindingSource([A, A]))), "binding_spec_malformed");
  assert.equal(codeOf(() => extractBindingSpecEntries(bindingSource([B, A]))), "binding_spec_unsorted");
});

test("binding spec digest is deterministic and order or content sensitive", () => {
  const digest = computeBindingSpecHash([A, B]);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, computeBindingSpecHash([A, B]));
  assert.notEqual(digest, computeBindingSpecHash([B, A]));
  assert.notEqual(digest, computeBindingSpecHash([A, C]));
  assert.notEqual(digest, computeBindingSpecHash([A]));
});

test("text digest ignores CRLF differences", () => {
  assert.equal(textSha256Hex(Buffer.from("[\r\n  1\r\n]\r\n")), textSha256Hex(Buffer.from("[\n  1\n]\n")));
});

test("frozen entry keys reject malformed specs", () => {
  assert.deepEqual(frozenEntryKeys([{ function_v0: { name: "settle" } }, { event_v0: { name: "Settled" } }]), [
    "function_v0:settle",
    "event_v0:Settled",
  ]);
  for (const bad of [null, [], {}, [null], [{}], [{ function_v0: {}, event_v0: {} }], [{ function_v0: { name: 1 } }]]) {
    assert.equal(codeOf(() => frozenEntryKeys(bad)), "frozen_spec_malformed");
  }
});

test("sdk entry keys map kinds and reject unsupported entries", () => {
  assert.deepEqual(
    sdkEntryKeys([
      { type: "scSpecEntryFunctionV0", functionV0: { name: "settle" } },
      { type: "scSpecEntryUdtErrorEnumV0", udtErrorEnumV0: { name: "ContractError" } },
    ]),
    ["function_v0:settle", "udt_error_enum_v0:ContractError"],
  );
  assert.equal(codeOf(() => sdkEntryKeys([{ type: "scSpecEntryFutureV9", futureV9: { name: "x" } }])), "binding_spec_malformed");
});

test("entry comparison reports both directions", () => {
  assert.deepEqual(compareEntryKeys(["a", "b"], ["b", "c"]), { missingFromBinding: ["c"], extraInBinding: ["a"] });
  assert.deepEqual(compareEntryKeys(["a"], ["a"]), { missingFromBinding: [], extraInBinding: [] });
});

function fixture() {
  const entries = [A, B];
  const frozenBytes = Buffer.from(JSON.stringify([{ function_v0: { name: "a" } }, { function_v0: { name: "b" } }]));
  const frozenKeys = frozenEntryKeys(JSON.parse(frozenBytes.toString("utf8")));
  const record = buildSpecHashRecord({ entries, frozenBytes, frozenKeys });
  return { entries, frozenBytes, frozenKeys, bindingKeys: ["function_v0:a", "function_v0:b"], record };
}

test("verification passes for an aligned binding and recorded digests", () => {
  assert.deepEqual(verifySpecHash(fixture()), []);
});

test("verification fails for a drifted binding, drifted frozen spec, or misalignment", () => {
  const base = fixture();
  assert.deepEqual(verifySpecHash({ ...base, entries: [A, C] }).map((failure) => failure.code), ["binding_hash_mismatch"]);
  assert.deepEqual(
    verifySpecHash({ ...base, frozenBytes: Buffer.from("[]") }).map((failure) => failure.code),
    ["frozen_hash_mismatch"],
  );
  const misaligned = verifySpecHash({ ...base, bindingKeys: ["function_v0:a", "function_v0:z"] });
  assert.deepEqual(misaligned.map((failure) => failure.code), ["spec_misaligned"]);
  assert.deepEqual(misaligned[0].missingFromBinding, ["function_v0:b"]);
  assert.deepEqual(misaligned[0].extraInBinding, ["function_v0:z"]);
});

test("verification rejects a missing or malformed record", () => {
  const base = fixture();
  for (const record of [null, {}, { ...base.record, schemaVersion: 2 }, { ...base.record, binding: { sha256: "xyz" } }]) {
    assert.deepEqual(verifySpecHash({ ...base, record }).map((failure) => failure.code), ["record_malformed"]);
  }
});

// End-to-end CLI checks. They decode real spec entries with the binding SDK, so
// they run only where `npm ci` has installed the binding dependencies.
const sdkInstalled = existsSync(join(repoRoot, "bindings", "upto-session", "node_modules", "@stellar", "stellar-sdk"));

test("cli exit codes: 0 verified, 1 drift, 2 malformed input", { skip: !sdkInstalled && "binding dependencies not installed" }, () => {
  const realEntries = extractBindingSpecEntries(readFileSync(join(repoRoot, "bindings", "upto-session", "src", "index.ts"), "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "spec-hash-"));
  try {
    const bindingPath = join(dir, "index.ts");
    const frozenPath = join(dir, "frozen.json");
    const recordPath = join(dir, "spec-hash.json");
    const subset = realEntries.slice(0, 5);
    writeFileSync(bindingPath, bindingSource(subset));
    const run = (...extra) =>
      spawnSync(
        process.execPath,
        [join(repoRoot, "scripts", "verify-binding-spec-hash.mjs"), "--binding", bindingPath, "--frozen", frozenPath, "--record", recordPath, ...extra],
        { encoding: "utf8" },
      );

    // Derive an aligned frozen spec from the same real entries via the SDK.
    const derived = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {createRequire} from "node:module"; import {pathToFileURL} from "node:url";
         const r=createRequire(process.argv[1]); const sdk=await import(pathToFileURL(r.resolve("@stellar/stellar-sdk/contract")).href);
         const kinds={scSpecEntryFunctionV0:"function_v0",scSpecEntryUdtStructV0:"udt_struct_v0",scSpecEntryUdtUnionV0:"udt_union_v0",scSpecEntryUdtEnumV0:"udt_enum_v0",scSpecEntryUdtErrorEnumV0:"udt_error_enum_v0",scSpecEntryEventV0:"event_v0"};
         const e=new sdk.Spec(JSON.parse(process.argv[2])).entries;
         console.log(JSON.stringify(e.map(x=>({[kinds[x.type]]:{name:String(x[Object.keys(x).find(k=>k!=="type")].name)}}))));`,
        join(repoRoot, "bindings", "upto-session", "package.json"),
        JSON.stringify(subset),
      ],
      { encoding: "utf8" },
    );
    assert.equal(derived.status, 0, derived.stderr);
    writeFileSync(frozenPath, derived.stdout);

    assert.equal(run("--write").status, 0);
    assert.equal(run().status, 0);
    assert.equal(JSON.parse(run("--json").stdout).ok, true);

    // Frozen spec gains an entry the binding lacks: misaligned and hash drift.
    const frozen = JSON.parse(derived.stdout);
    writeFileSync(frozenPath, JSON.stringify([...frozen, { function_v0: { name: "brand_new" } }]));
    const drift = run();
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /missing from binding: function_v0:brand_new/);

    // Malformed inputs fail closed with exit 2.
    writeFileSync(bindingPath, "export const nothing = true;");
    assert.equal(run().status, 2);
    writeFileSync(bindingPath, bindingSource(subset));
    writeFileSync(frozenPath, "not json");
    assert.equal(run().status, 2);
    writeFileSync(frozenPath, derived.stdout);
    writeFileSync(recordPath, "{");
    assert.equal(run().status, 2);
    assert.equal(spawnSync(process.execPath, [join(repoRoot, "scripts", "verify-binding-spec-hash.mjs"), "--bogus"], { encoding: "utf8" }).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
