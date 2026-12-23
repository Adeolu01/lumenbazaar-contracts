import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const RELEASE_INDEX_SCHEMA_VERSION = 1;
export const RELEASE_INDEX_KIND = "content-addressed-release-index";
export const REQUIRED_RELEASE_ROLES = Object.freeze([
  "wasm",
  "spec",
  "bindings",
  "manifest",
  "provenance",
  "security-evidence",
]);

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MUTABLE_URL_PATTERN = /^https?:\/\//i;

function sha256File(absPath) {
  const bytes = readFileSync(absPath);
  return {
    digest: createHash("sha256").update(bytes).digest("hex"),
    size: statSync(absPath).size,
  };
}

export function defaultReleaseIndexSpecs({ includeWasm = true } = {}) {
  const entries = [
    {
      logicalRole: "spec",
      path: "artifacts/spec/upto-session.json",
      mediaType: "application/json",
    },
    {
      logicalRole: "bindings",
      path: "bindings/upto-session/src/index.ts",
      mediaType: "application/typescript",
    },
    {
      logicalRole: "bindings",
      path: "bindings/upto-session/package.json",
      mediaType: "application/json",
    },
    {
      logicalRole: "manifest",
      path: "deployments/testnet-2026-10-20.json",
      mediaType: "application/json",
    },
    {
      logicalRole: "provenance",
      path: "artifacts/audit-readiness/interface-freeze.json",
      mediaType: "application/json",
    },
    {
      logicalRole: "security-evidence",
      path: "docs/security-checklist.md",
      mediaType: "text/markdown",
    },
  ];
  if (includeWasm) {
    entries.unshift({
      logicalRole: "wasm",
      path: "target/wasm32v1-none/release/upto_session.wasm",
      mediaType: "application/wasm",
    });
  }
  return entries;
}

export function buildReleaseIndex({ repoRoot, specs }) {
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new Error("Release index requires at least one artifact spec.");
  }

  const artifacts = specs.map((spec) => {
    if (!spec?.logicalRole || !spec?.path || !spec?.mediaType) {
      throw new Error("Every release index entry requires logicalRole, path, and mediaType.");
    }
    if (MUTABLE_URL_PATTERN.test(spec.path)) {
      throw new Error(`Release index artifact path cannot be a mutable URL: ${spec.path}`);
    }
    const absPath = join(repoRoot, spec.path);
    if (!existsSync(absPath)) {
      throw new Error(`Release index artifact is missing: ${spec.path}`);
    }
    const { digest, size } = sha256File(absPath);
    return {
      logicalRole: spec.logicalRole,
      path: spec.path,
      mediaType: spec.mediaType,
      algorithm: "sha256",
      digest,
      size,
    };
  });

  artifacts.sort((a, b) => {
    if (a.logicalRole !== b.logicalRole) return a.logicalRole < b.logicalRole ? -1 : 1;
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    return 0;
  });

  return {
    schemaVersion: RELEASE_INDEX_SCHEMA_VERSION,
    kind: RELEASE_INDEX_KIND,
    digestAlgorithm: "sha256",
    artifacts,
  };
}

export function serializeReleaseIndex(index) {
  return `${JSON.stringify(index, null, 2)}\n`;
}

export function verifyReleaseIndex(index, repoRoot, { requiredRoles = REQUIRED_RELEASE_ROLES } = {}) {
  if (index?.schemaVersion !== RELEASE_INDEX_SCHEMA_VERSION || index?.kind !== RELEASE_INDEX_KIND) {
    throw new Error("Release index has an invalid schemaVersion or kind.");
  }
  if (!Array.isArray(index.artifacts) || index.artifacts.length === 0) {
    throw new Error("Release index contains no artifacts.");
  }

  const seenRoles = new Set();
  for (let i = 0; i < index.artifacts.length; i += 1) {
    const entry = index.artifacts[i];
    if (!entry.logicalRole || !entry.path || !entry.mediaType) {
      throw new Error(`Release index entry ${i} is missing required metadata.`);
    }
    if (MUTABLE_URL_PATTERN.test(entry.path) || Object.hasOwn(entry, "url")) {
      throw new Error(`Release index entry ${entry.path} must not rely on a mutable URL.`);
    }
    if (entry.algorithm !== "sha256" || !SHA256_PATTERN.test(entry.digest ?? "")) {
      throw new Error(`Release index entry ${entry.path} has an invalid digest.`);
    }
    if (!Number.isInteger(entry.size) || entry.size < 0) {
      throw new Error(`Release index entry ${entry.path} has an invalid byte size.`);
    }
    if (i > 0) {
      const prev = index.artifacts[i - 1];
      const outOfOrder =
        prev.logicalRole > entry.logicalRole ||
        (prev.logicalRole === entry.logicalRole && prev.path >= entry.path);
      if (outOfOrder) {
        throw new Error(`Release index ordering is non-deterministic at ${entry.path}.`);
      }
    }

    const absPath = join(repoRoot, entry.path);
    if (!existsSync(absPath)) {
      throw new Error(`Indexed release artifact is missing: ${entry.path}`);
    }
    const actual = sha256File(absPath);
    if (actual.digest !== entry.digest || actual.size !== entry.size) {
      throw new Error(`Release index digest/size mismatch for ${entry.path}.`);
    }
    seenRoles.add(entry.logicalRole);
  }

  for (const role of requiredRoles) {
    if (!seenRoles.has(role)) {
      throw new Error(`Release index is missing required logical role: ${role}`);
    }
  }
}

export function writeReleaseIndex(outPath, index) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, serializeReleaseIndex(index), "utf8");
}
