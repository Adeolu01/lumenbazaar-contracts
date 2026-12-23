import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  computeSimulationEvidenceSha256,
  sanitizeSimulationEvidence,
  serializeSimulationEvidence,
  validateSimulationEvidence,
  verifyManifestSimulationEvidence,
  writeSimulationEvidence,
} from "./simulation-evidence.mjs";

const SYNTHETIC_SEED = "SBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAF";

test("sanitizeSimulationEvidence is deterministic and redacts credentials and large diagnostics", () => {
  const input = {
    operation: "deploy",
    contract: "upto-session",
    network: "testnet",
    requestXdr: "AAAAAgAAAABtestrequestxdr",
    transactionHash: "a".repeat(64),
    extraSecrets: ["super-secret-token"],
    simulation: {
      latestLedger: 123456,
      minResourceFee: "50420",
      transactionData: "AAAAAQAAAAJtxdata",
      cost: { cpuInsns: "1234567", memBytes: "45678" },
      diagnosticEventsXdr: ["huge-diagnostic-payload"],
      restorePreamble: { minResourceFee: "999" },
      results: [{ auth: ["auth-entry-1", "auth-entry-2"] }],
      error: `Auth failed for ${SYNTHETIC_SEED} with token super-secret-token`,
    },
  };

  const first = sanitizeSimulationEvidence(input);
  const second = sanitizeSimulationEvidence(input);

  assert.equal(serializeSimulationEvidence(first), serializeSimulationEvidence(second));
  assert.equal(computeSimulationEvidenceSha256(first), computeSimulationEvidenceSha256(second));

  const raw = serializeSimulationEvidence(first);
  assert.equal(raw.includes(SYNTHETIC_SEED), false);
  assert.equal(raw.includes("super-secret-token"), false);
  assert.equal(raw.includes("huge-diagnostic-payload"), false);
  assert.equal(raw.includes("auth-entry-1"), false);
  assert.equal(first.result.authEntryCount, 2);
  assert.equal(first.result.latestLedger, 123456);
});

test("verifyManifestSimulationEvidence rejects missing, tampered, or mismatched simulation evidence", () => {
  const root = mkdtempSync(join(tmpdir(), "sim-evidence-"));
  try {
    const evidence = sanitizeSimulationEvidence({
      operation: "upload",
      contract: "upto-session",
      requestXdr: "AAAAAgAAAABupload",
      transactionHash: "b".repeat(64),
      simulation: {
        latestLedger: 100,
        minResourceFee: "1000",
        transactionData: "AAAAtxdata",
        results: [{ auth: [] }],
      },
    });
    const written = writeSimulationEvidence(join(root, "artifacts", "testnet", "simulations"), evidence);
    const relPath = written.path.slice(root.length + 1).replaceAll("\\", "/");

    const validManifest = {
      schemaVersion: 3,
      contracts: {
        "upto-session": {
          upload: {
            transactionHash: "b".repeat(64),
            simulationEvidence: { path: relPath, sha256: written.sha256 },
          },
        },
      },
    };
    verifyManifestSimulationEvidence(validManifest, root, "valid-manifest");

    const tamperedManifest = {
      schemaVersion: 3,
      contracts: {
        "upto-session": {
          upload: {
            transactionHash: "b".repeat(64),
            simulationEvidence: { path: relPath, sha256: "f".repeat(64) },
          },
        },
      },
    };
    assert.throws(
      () => verifyManifestSimulationEvidence(tamperedManifest, root, "tampered"),
      /sha256 mismatch/,
    );

    const missingManifest = {
      schemaVersion: 3,
      contracts: {
        "upto-session": {
          upload: {
            transactionHash: "b".repeat(64),
          },
        },
      },
    };
    assert.throws(
      () => verifyManifestSimulationEvidence(missingManifest, root, "missing"),
      /missing simulationEvidence/,
    );

    assert.throws(
      () => validateSimulationEvidence(evidence, `{"signedEnvelope":"${SYNTHETIC_SEED}"}`, "bad"),
      /secret key material/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
