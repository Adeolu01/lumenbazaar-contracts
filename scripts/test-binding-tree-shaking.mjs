// Import smoke test: bundles small consumers of the built binding and checks
// that code they did not ask for is left out.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { bindingRoot, createBindingConsumer } from "./lib/binding-consumer.mjs";
import { BINDING_ENTRY_POINTS } from "./lib/binding-export-matrix.mjs";

const platforms = ["browser", "node"];
let consumer;
let esbuild;
before(() => {
  consumer = createBindingConsumer();
  esbuild = createRequire(join(bindingRoot, "package.json"))("esbuild");
});
after(async () => {
  await esbuild?.stop();
  consumer?.cleanup();
});

/** Returns the bundled text and the input modules that contributed bytes to it. */
async function bundle(contents, platform) {
  const result = await esbuild.build({
    stdin: { contents, resolveDir: consumer.root, loader: "js" },
    absWorkingDir: consumer.root,
    bundle: true,
    format: "esm",
    platform,
    treeShaking: true,
    metafile: true,
    write: false,
    logLevel: "silent",
  });
  const [output] = Object.values(result.metafile.outputs);
  const included = Object.entries(output.inputs)
    .filter(([, input]) => input.bytesInOutput > 0)
    .map(([path]) => path.replaceAll("\\", "/"));
  return { text: result.outputFiles[0].text, included };
}

const usesStellarSdk = (path) => path.includes("@stellar/");

for (const platform of platforms) {
  for (const entry of BINDING_ENTRY_POINTS.filter(({ sdkFree }) => sdkFree)) {
    test(`${entry.subpath} bundles for ${platform} without the Stellar SDK`, async () => {
      const specifier = `upto-session${entry.subpath.slice(1)}`;
      const { included, text } = await bundle(
        `import { ${entry.exports[0]} } from "${specifier}";\nconsole.log(${entry.exports[0]});`,
        platform,
      );
      assert.ok(included.some((path) => path.endsWith(`dist/${entry.module}.js`)));
      assert.deepEqual(included.filter(usesStellarSdk), []);
      assert.ok(!included.some((path) => path.endsWith("dist/index.js")));
      assert.ok(text.length < 20_000, `${entry.subpath} bundle is ${text.length} bytes`);
    });
  }
}

test("a single root import leaves unused binding helpers out", async () => {
  const { included } = await bundle(
    'import { CONTRACT_ERROR_CODES } from "upto-session";\nconsole.log(CONTRACT_ERROR_CODES);',
    "node",
  );
  assert.ok(included.some((path) => path.endsWith("dist/contractErrors.js")));
  for (const unused of ["sessionId", "usageReceipt", "transactionEvidence", "exportMatrix", "simulation"]) {
    assert.ok(!included.some((path) => path.endsWith(`dist/${unused}.js`)), `${unused} was not tree-shaken`);
  }
});

test("an unlisted subpath fails the bundle", async () => {
  await assert.rejects(bundle('import "upto-session/dist/index.js";', "browser"), /Could not resolve "upto-session\/dist\/index\.js"/);
});
