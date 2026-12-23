import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SIMULATION_EVIDENCE_SCHEMA_VERSION = 1;
export const SIMULATION_EVIDENCE_KIND = "rpc-simulation-evidence";

const SECRET_SEED_PATTERN = /\bS[A-Z2-7]{55}\b/g;
const LONG_HEX_SECRET_PATTERN = /\b[a-f0-9]{64,}\b/gi;
const MAX_ERROR_LEN = 240;

const SENSITIVE_KEYS = new Set([
  "auth",
  "authorization",
  "credentials",
  "diagnosticEvents",
  "diagnosticEventsXdr",
  "events",
  "mnemonic",
  "privateKey",
  "restorePreamble",
  "secret",
  "seed",
  "seedPhrase",
  "signature",
  "signedEnvelope",
  "signedPayload",
  "signedXdr",
  "stateChanges",
]);

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function redactText(text, extraSecrets = []) {
  if (typeof text !== "string") return "";
  let out = text.replace(SECRET_SEED_PATTERN, "[REDACTED_SECRET]");
  for (const secret of extraSecrets) {
    if (typeof secret === "string" && secret.length > 0) {
      out = out.replaceAll(secret, "[REDACTED]");
    }
  }
  out = out.replace(LONG_HEX_SECRET_PATTERN, "[REDACTED_HEX]");
  return out.length > MAX_ERROR_LEN ? `${out.slice(0, MAX_ERROR_LEN)}...` : out;
}

function stripSensitiveFields(value, extraSecrets = []) {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveFields(item, extraSecrets));
  }
  if (value !== null && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      if (SENSITIVE_KEYS.has(key)) {
        continue;
      }
      sorted[key] = stripSensitiveFields(value[key], extraSecrets);
    }
    return sorted;
  }
  if (typeof value === "string") {
    return redactText(value, extraSecrets);
  }
  return value;
}

export function canonicalizeJson(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJson(item));
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalizeJson(value[key]);
    }
    return out;
  }
  return value;
}

export function serializeSimulationEvidence(evidence) {
  return `${JSON.stringify(canonicalizeJson(evidence), null, 2)}\n`;
}

export function computeSimulationEvidenceSha256(evidence) {
  return sha256Hex(serializeSimulationEvidence(evidence));
}

export function sanitizeSimulationEvidence({
  operation,
  contract,
  network = "testnet",
  requestXdr,
  simulation,
  transactionHash = null,
  extraSecrets = [],
}) {
  if (typeof operation !== "string" || operation.length === 0) {
    throw new Error("Simulation evidence requires a non-empty operation.");
  }
  if (typeof contract !== "string" || contract.length === 0) {
    throw new Error("Simulation evidence requires a non-empty contract name.");
  }
  if (typeof requestXdr !== "string" || requestXdr.length === 0) {
    throw new Error("Simulation evidence requires requestXdr.");
  }
  if (!simulation || typeof simulation !== "object") {
    throw new Error("Simulation evidence requires a simulation result object.");
  }

  const sanitizedCost = simulation.cost
    ? {
        cpuInsns: String(simulation.cost.cpuInsns ?? "0"),
        memBytes: String(simulation.cost.memBytes ?? "0"),
      }
    : null;

  const evidence = canonicalizeJson({
    schemaVersion: SIMULATION_EVIDENCE_SCHEMA_VERSION,
    kind: SIMULATION_EVIDENCE_KIND,
    network,
    contract,
    operation,
    transactionHash,
    requestDigest: sha256Hex(requestXdr),
    result: {
      status: simulation.error ? "error" : "ok",
      latestLedger: Number.isInteger(simulation.latestLedger) ? simulation.latestLedger : null,
      minResourceFee: simulation.minResourceFee !== undefined ? String(simulation.minResourceFee) : null,
      transactionDataDigest:
        typeof simulation.transactionData === "string" && simulation.transactionData.length > 0
          ? sha256Hex(simulation.transactionData)
          : null,
      authEntryCount: Array.isArray(simulation.results?.[0]?.auth)
        ? simulation.results[0].auth.length
        : 0,
      cost: sanitizedCost,
      error: simulation.error ? redactText(String(simulation.error), extraSecrets) : null,
    },
    redactedFields: ["auth", "diagnosticEventsXdr", "signedEnvelope", "restorePreamble"],
    metadata: stripSensitiveFields(
      {
        resultsCount: Array.isArray(simulation.results) ? simulation.results.length : 0,
      },
      extraSecrets,
    ),
  });

  return evidence;
}

export function writeSimulationEvidence(evidenceDir, evidence) {
  const digest = computeSimulationEvidenceSha256(evidence);
  const fileName = `${evidence.contract}-${evidence.operation}-${digest.slice(0, 12)}.json`;
  const targetPath = join(evidenceDir, fileName);
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, serializeSimulationEvidence(evidence), "utf8");
  return {
    path: targetPath,
    sha256: digest,
  };
}

export function validateSimulationEvidence(evidence, rawSource, label = "simulation evidence") {
  if (SECRET_SEED_PATTERN.test(rawSource)) {
    SECRET_SEED_PATTERN.lastIndex = 0;
    throw new Error(`${label} contains Stellar secret key material.`);
  }
  SECRET_SEED_PATTERN.lastIndex = 0;
  for (const forbidden of ["signedEnvelope", "seedPhrase", "mnemonic", "privateKey"]) {
    if (Object.hasOwn(evidence, forbidden) || new RegExp(`"${forbidden}"\\s*:`).test(rawSource)) {
      throw new Error(`${label} contains forbidden sensitive field ${forbidden}.`);
    }
  }
  if (evidence.schemaVersion !== SIMULATION_EVIDENCE_SCHEMA_VERSION || evidence.kind !== SIMULATION_EVIDENCE_KIND) {
    throw new Error(`${label} has invalid schemaVersion or kind.`);
  }
  if (!/^[a-f0-9]{64}$/.test(evidence.requestDigest ?? "")) {
    throw new Error(`${label} is missing a valid requestDigest.`);
  }
  if (!evidence.result || !["ok", "error"].includes(evidence.result.status)) {
    throw new Error(`${label} has an invalid simulation result status.`);
  }
}

export function verifyManifestSimulationEvidence(manifest, repoRoot, label = "manifest") {
  const contracts = manifest?.contracts ?? {};
  for (const [contractName, contract] of Object.entries(contracts)) {
    for (const op of ["upload", "deploy", "initialize"]) {
      const entry = contract?.[op];
      if (!entry) continue;
      if (entry.simulationEvidence === undefined) {
        if ((manifest.schemaVersion ?? 1) >= 3) {
          throw new Error(`${label} ${contractName}.${op} is missing simulationEvidence.`);
        }
        continue;
      }
      const ref = entry.simulationEvidence;
      if (typeof ref?.path !== "string" || !/^[a-f0-9]{64}$/.test(ref?.sha256 ?? "")) {
        throw new Error(`${label} ${contractName}.${op} has malformed simulationEvidence reference.`);
      }
      const absPath = join(repoRoot, ref.path);
      if (!existsSync(absPath)) {
        throw new Error(`${label} ${contractName}.${op} references missing simulation evidence: ${ref.path}`);
      }
      const raw = readFileSync(absPath, "utf8");
      const parsed = JSON.parse(raw);
      validateSimulationEvidence(parsed, raw, `${label} (${ref.path})`);
      const actualSha = computeSimulationEvidenceSha256(parsed);
      if (actualSha !== ref.sha256) {
        throw new Error(`${label} ${contractName}.${op} simulationEvidence sha256 mismatch.`);
      }
      if (entry.transactionHash && parsed.transactionHash && parsed.transactionHash !== entry.transactionHash) {
        throw new Error(`${label} ${contractName}.${op} simulationEvidence transactionHash mismatch.`);
      }
    }
  }
}
