import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export const SPEC_SEMANTIC_HASH_ALGORITHM = "sha256";

function canonicalizeValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalizeValue(value[key]);
    }
    return out;
  }
  return value;
}

export function canonicalizeContractSpec(spec) {
  if (!spec || typeof spec !== "object") {
    throw new Error("Contract spec must be a JSON object or array.");
  }
  return JSON.stringify(canonicalizeValue(spec));
}

export function computeSpecSemanticHash(spec) {
  const canonical = canonicalizeContractSpec(spec);
  const digest = createHash(SPEC_SEMANTIC_HASH_ALGORITHM).update(canonical, "utf8").digest("hex");
  return {
    algorithm: SPEC_SEMANTIC_HASH_ALGORITHM,
    digest,
  };
}

export function renderSpecSemanticHashModule(semanticHash) {
  return (
    `export const CONTRACT_SPEC_SEMANTIC_HASH = Object.freeze({\n` +
    `  algorithm: ${JSON.stringify(semanticHash.algorithm)},\n` +
    `  digest: ${JSON.stringify(semanticHash.digest)},\n` +
    `});\n`
  );
}

export function verifyBindingSemanticHash({ specPath, packageJsonPath, specHashModulePath }) {
  if (!existsSync(specPath)) {
    throw new Error(`Contract spec not found: ${specPath}`);
  }
  if (!existsSync(packageJsonPath)) {
    throw new Error(`Binding package.json not found: ${packageJsonPath}`);
  }
  if (!existsSync(specHashModulePath)) {
    throw new Error(`Binding specSemanticHash module not found: ${specHashModulePath}`);
  }

  const expected = computeSpecSemanticHash(JSON.parse(readFileSync(specPath, "utf8")));
  const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  const pkgHash = pkg?.lumenbazaar?.specSemanticHash;

  if (
    pkgHash?.algorithm !== expected.algorithm ||
    pkgHash?.digest !== expected.digest
  ) {
    throw new Error(
      `Stale binding package metadata: expected specSemanticHash ${expected.digest}, got ${pkgHash?.digest ?? "missing"}.`,
    );
  }

  const modSource = readFileSync(specHashModulePath, "utf8");
  if (!modSource.includes(expected.digest) || !modSource.includes(expected.algorithm)) {
    throw new Error(
      `Stale binding source metadata in ${specHashModulePath}: expected digest ${expected.digest}.`,
    );
  }

  return expected;
}
