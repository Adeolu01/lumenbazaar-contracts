import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { bindingRoot, createBindingConsumer } from "./lib/binding-consumer.mjs";
import {
  BINDING_ENTRY_POINTS,
  applyBindingPackageManifest,
  bindingEntryPointDocs,
} from "./lib/binding-export-matrix.mjs";

const packageJson = JSON.parse(readFileSync(join(bindingRoot, "package.json"), "utf8"));
const specifierOf = ({ subpath }) => `upto-session${subpath.slice(1)}`;
const runtimeNames = (namespace) =>
  Object.keys(namespace).filter((name) => name !== "default" && name !== "__esModule" && name !== "module.exports").sort();

let consumer;
let loaders;
before(async () => {
  consumer = createBindingConsumer();
  const { load } = await import(pathToFileURL(join(consumer.root, "load.mjs")).href);
  const require = createRequire(join(consumer.root, "consumer.cjs"));
  loaders = { import: load, require: async (specifier) => require(specifier) };
});
after(() => consumer?.cleanup());

test("committed package.json and README match the export matrix", () => {
  assert.deepEqual(applyBindingPackageManifest(packageJson), packageJson);
  const readme = readFileSync(join(bindingRoot, "README.md"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(readme.includes(bindingEntryPointDocs().join("\n")), "README entry point section drifted");
});

test("every entry point loads under import and require with the same names", async () => {
  for (const entry of BINDING_ENTRY_POINTS) {
    const esm = await loaders.import(specifierOf(entry));
    const cjs = await loaders.require(specifierOf(entry));
    for (const name of entry.exports) {
      assert.notEqual(esm[name], undefined, `${entry.subpath} import is missing ${name}`);
      assert.notEqual(cjs[name], undefined, `${entry.subpath} require is missing ${name}`);
    }
    if (entry.subpath !== ".") {
      assert.deepEqual(runtimeNames(cjs), runtimeNames(esm), `${entry.subpath} export names differ`);
    }
  }
});

test("require resolves real CommonJS files", () => {
  const require = createRequire(join(consumer.root, "consumer.cjs"));
  for (const entry of BINDING_ENTRY_POINTS) {
    assert.match(require.resolve(specifierOf(entry)).replaceAll("\\", "/"), /\/dist\/cjs\/\w+\.js$/);
  }
});

test("the typed matrix agrees with the package exports", async () => {
  for (const load of Object.values(loaders)) {
    const { BINDING_EXPORT_MATRIX, resolveBindingEntryPoint } = await load("upto-session/export-matrix");
    assert.deepEqual(
      BINDING_EXPORT_MATRIX,
      BINDING_ENTRY_POINTS.map(({ subpath, sdkFree }) => ({ subpath, sdkFree })),
    );
    assert.ok(Object.isFrozen(BINDING_EXPORT_MATRIX));
    for (const bad of ["", "./index", "./dist/index.js", "./Errors", "errors"]) {
      assert.throws(() => resolveBindingEntryPoint(bad), /Unsupported binding entry point/);
    }
  }
});

test("unlisted subpaths fail at resolution under both loaders", async () => {
  for (const [kind, load] of Object.entries(loaders)) {
    for (const specifier of ["upto-session/dist/index.js", "upto-session/unknown"]) {
      await assert.rejects(load(specifier), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }, `${kind} ${specifier}`);
    }
  }
});

test("cross-network and malformed identities are rejected before a client exists", async () => {
  for (const [kind, load] of Object.entries(loaders)) {
    const { createValidatedClient } = await load("upto-session/client-validation");
    const { Networks, StrKey } = await load("upto-session");
    const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
    const deployment = {
      contractId,
      networkPassphrase: Networks.TESTNET,
      network: "testnet",
      manifestSha256: "a".repeat(64),
    };
    const options = { contractId, networkPassphrase: Networks.TESTNET, rpcUrl: "https://rpc.invalid" };
    assert.ok(createValidatedClient(options, deployment), kind);
    for (const [override, message] of [
      [{ networkPassphrase: Networks.PUBLIC }, /does not match/],
      [{ contractId: "not-a-contract" }, /invalid or does not match/],
    ]) {
      assert.throws(() => createValidatedClient({ ...options, ...override }, deployment), message, kind);
    }
    assert.throws(() => createValidatedClient(options, { ...deployment, manifestSha256: "zz" }), /identity/);
  }
});

test("types resolve for ESM and CommonJS TypeScript consumers", () => {
  const source = BINDING_ENTRY_POINTS.map(
    (entry, index) =>
      `import { ${entry.exports[0]} as value${index} } from "${specifierOf(entry)}";\nexport const used${index} = value${index};`,
  ).join("\n");
  writeFileSync(join(consumer.root, "esm.mts"), `${source}\n`);
  writeFileSync(join(consumer.root, "commonjs.cts"), `${source}\n`);
  writeFileSync(
    join(consumer.root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "nodenext",
        moduleResolution: "nodenext",
        target: "es2022",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      files: ["esm.mts", "commonjs.cts"],
    }),
  );
  const tsc = join(bindingRoot, "node_modules", "typescript", "bin", "tsc");
  try {
    execFileSync(process.execPath, [tsc, "-p", consumer.root], { stdio: "pipe" });
  } catch (error) {
    assert.fail(String(error.stdout));
  }
});
