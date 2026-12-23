import { createHash } from "node:crypto";
import { join } from "node:path";

export class NetworkNamespaceError extends Error {}

export function computeNetworkIdHex(passphrase) {
  if (!passphrase || typeof passphrase !== "string") {
    throw new NetworkNamespaceError("Network passphrase must be a non-empty string");
  }
  return createHash("sha256").update(passphrase, "utf8").digest("hex");
}

export function resolveNamespacedPaths({ baseDir, networkName, passphrase, runId = "default" }) {
  if (!networkName || !/^[a-z0-9-]+$/.test(networkName)) {
    throw new NetworkNamespaceError(`Invalid network name "${networkName}"`);
  }
  if (!runId || !/^[a-zA-Z0-9_-]+$/.test(runId)) {
    throw new NetworkNamespaceError(`Invalid runId "${runId}"`);
  }
  const networkId = computeNetworkIdHex(passphrase);
  const namespace = `${networkName}-${networkId.slice(0, 12)}`;
  const root = join(baseDir, namespace);
  return {
    networkName,
    networkId,
    namespace,
    manifestPath: join(root, "manifest.json"),
    cachePath: join(root, "cache.json"),
    checkpointPath: join(root, `checkpoint-${runId}.json`),
    evidencePath: join(root, `evidence-${runId}.json`),
  };
}

export function validateArtifactForNetwork(artifact, { expectedNetworkName, expectedPassphrase }) {
  const expectedNetworkId = computeNetworkIdHex(expectedPassphrase);
  if (!artifact || typeof artifact !== "object") {
    throw new NetworkNamespaceError("Artifact must be an object");
  }
  if (artifact.networkId !== expectedNetworkId) {
    throw new NetworkNamespaceError(
      `Network ID mismatch (name="${artifact.networkName}"): expected ${expectedNetworkId}, got ${artifact.networkId}`,
    );
  }
  if (artifact.networkName !== expectedNetworkName) {
    throw new NetworkNamespaceError(
      `Network name mismatch: expected "${expectedNetworkName}", got "${artifact.networkName}"`,
    );
  }
  return true;
}
