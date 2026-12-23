import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  computeSpecSemanticHash,
  renderSpecSemanticHashModule,
  verifyBindingSemanticHash,
} from "./spec-semantic-hash.mjs";

test("formatting-only spec changes do not alter the semantic hash, while interface changes do", () => {
  const specA = {
    contract: "upto-session",
    interfaceVersion: 3,
    functions: [{ name: "create_session", inputs: ["buyer", "seller"], outputs: ["BytesN<32>"] }],
  };
  const specReorderedAndPretty = JSON.parse(
    `{\n  "interfaceVersion": 3,\n  "functions": [{\n    "outputs": ["BytesN<32>"],\n    "inputs": ["buyer", "seller"],\n    "name": "create_session"\n  }],\n  "contract": "upto-session"\n}`,
  );
  const specInterfaceChanged = {
    ...specA,
    functions: [{ name: "create_session", inputs: ["buyer", "seller", "memo"], outputs: ["BytesN<32>"] }],
  };

  const hashA = computeSpecSemanticHash(specA);
  const hashB = computeSpecSemanticHash(specReorderedAndPretty);
  const hashC = computeSpecSemanticHash(specInterfaceChanged);

  assert.equal(hashA.algorithm, "sha256");
  assert.match(hashA.digest, /^[a-f0-9]{64}$/);
  assert.equal(hashA.digest, hashB.digest);
  assert.notEqual(hashA.digest, hashC.digest);
});

test("verifyBindingSemanticHash fails on stale package or module metadata", () => {
  const dir = mkdtempSync(join(tmpdir(), "spec-hash-"));
  try {
    const specPath = join(dir, "spec.json");
    const packageJsonPath = join(dir, "package.json");
    const specHashModulePath = join(dir, "specSemanticHash.ts");

    const spec = { contract: "upto-session", interfaceVersion: 3 };
    writeFileSync(specPath, JSON.stringify(spec, null, 2), "utf8");
    const expected = computeSpecSemanticHash(spec);

    writeFileSync(
      packageJsonPath,
      JSON.stringify({ name: "upto-session", lumenbazaar: { specSemanticHash: expected } }),
      "utf8",
    );
    writeFileSync(specHashModulePath, renderSpecSemanticHashModule(expected), "utf8");

    assert.deepEqual(
      verifyBindingSemanticHash({ specPath, packageJsonPath, specHashModulePath }),
      expected,
    );

    // Mutate spec without updating package.json -> stale metadata failure
    writeFileSync(specPath, JSON.stringify({ contract: "upto-session", interfaceVersion: 4 }), "utf8");
    assert.throws(
      () => verifyBindingSemanticHash({ specPath, packageJsonPath, specHashModulePath }),
      /Stale binding package metadata/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
