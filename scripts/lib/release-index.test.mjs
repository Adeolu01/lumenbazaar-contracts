import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildReleaseIndex,
  REQUIRED_RELEASE_ROLES,
  serializeReleaseIndex,
  verifyReleaseIndex,
} from "./release-index.mjs";

function seedTempReleaseTree(root) {
  const files = {
    "target/wasm32v1-none/release/upto_session.wasm": "wasm-bytes",
    "artifacts/spec/upto-session.json": '{"spec":1}\n',
    "bindings/upto-session/src/index.ts": "export const v = 1;\n",
    "deployments/testnet-2026-10-20.json": '{"network":"testnet"}\n',
    "artifacts/audit-readiness/interface-freeze.json": '{"files":[]}\n',
    "docs/security-checklist.md": "# Security Checklist\n",
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return [
    { logicalRole: "security-evidence", path: "docs/security-checklist.md", mediaType: "text/markdown" },
    { logicalRole: "wasm", path: "target/wasm32v1-none/release/upto_session.wasm", mediaType: "application/wasm" },
    { logicalRole: "spec", path: "artifacts/spec/upto-session.json", mediaType: "application/json" },
    { logicalRole: "bindings", path: "bindings/upto-session/src/index.ts", mediaType: "application/typescript" },
    { logicalRole: "manifest", path: "deployments/testnet-2026-10-20.json", mediaType: "application/json" },
    { logicalRole: "provenance", path: "artifacts/audit-readiness/interface-freeze.json", mediaType: "application/json" },
  ];
}

test("buildReleaseIndex is deterministic and verifyReleaseIndex fails on byte tampering or missing roles", () => {
  const root = mkdtempSync(join(tmpdir(), "release-index-"));
  try {
    const specs = seedTempReleaseTree(root);
    const first = buildReleaseIndex({ repoRoot: root, specs });
    const second = buildReleaseIndex({ repoRoot: root, specs: [...specs].reverse() });

    assert.equal(serializeReleaseIndex(first), serializeReleaseIndex(second));
    verifyReleaseIndex(first, root, { requiredRoles: REQUIRED_RELEASE_ROLES });

    // Missing required role fails closed
    const missingRole = {
      ...first,
      artifacts: first.artifacts.filter((a) => a.logicalRole !== "provenance"),
    };
    assert.throws(
      () => verifyReleaseIndex(missingRole, root, { requiredRoles: REQUIRED_RELEASE_ROLES }),
      /missing required logical role: provenance/,
    );

    // Mutable URL as identity fails closed
    assert.throws(
      () =>
        buildReleaseIndex({
          repoRoot: root,
          specs: [{ logicalRole: "wasm", path: "https://example.com/app.wasm", mediaType: "application/wasm" }],
        }),
      /mutable URL/,
    );

    // Changing a single byte invalidates verification
    writeFileSync(join(root, "artifacts/spec/upto-session.json"), '{"spec":2}\n', "utf8");
    assert.throws(
      () => verifyReleaseIndex(first, root, { requiredRoles: REQUIRED_RELEASE_ROLES }),
      /digest\/size mismatch/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
