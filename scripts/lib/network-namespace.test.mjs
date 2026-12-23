import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  NetworkNamespaceError,
  computeNetworkIdHex,
  resolveNamespacedPaths,
  validateArtifactForNetwork,
} from "./network-namespace.mjs";

test("concurrent operations on separate synthetic networks use isolated namespaces (#347)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lumenbazaar-ns-"));
  try {
    const localPaths = resolveNamespacedPaths({
      baseDir: dir,
      networkName: "local",
      passphrase: "Standalone Network ; February 2017",
      runId: "run-1",
    });
    const testnetPaths = resolveNamespacedPaths({
      baseDir: dir,
      networkName: "testnet",
      passphrase: "Test SDF Network ; September 2015",
      runId: "run-2",
    });

    assert.notEqual(localPaths.checkpointPath, testnetPaths.checkpointPath);
    assert.notEqual(localPaths.manifestPath, testnetPaths.manifestPath);

    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, localPaths.namespace), { recursive: true });
    mkdirSync(join(dir, testnetPaths.namespace), { recursive: true });

    await Promise.all([
      Promise.resolve().then(() =>
        writeFileSync(
          localPaths.checkpointPath,
          JSON.stringify({ networkName: "local", networkId: localPaths.networkId, step: "local" }),
        ),
      ),
      Promise.resolve().then(() =>
        writeFileSync(
          testnetPaths.checkpointPath,
          JSON.stringify({
            networkName: "testnet",
            networkId: testnetPaths.networkId,
            step: "testnet",
          }),
        ),
      ),
    ]);

    const localData = JSON.parse(readFileSync(localPaths.checkpointPath, "utf8"));
    const testnetData = JSON.parse(readFileSync(testnetPaths.checkpointPath, "utf8"));
    assert.equal(localData.step, "local");
    assert.equal(testnetData.step, "testnet");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("human-readable network name cannot override a mismatched network ID (#347)", () => {
  const spoofedArtifact = {
    networkName: "testnet",
    networkId: computeNetworkIdHex("Standalone Network ; February 2017"),
  };

  assert.throws(
    () =>
      validateArtifactForNetwork(spoofedArtifact, {
        expectedNetworkName: "testnet",
        expectedPassphrase: "Test SDF Network ; September 2015",
      }),
    NetworkNamespaceError,
  );
});
