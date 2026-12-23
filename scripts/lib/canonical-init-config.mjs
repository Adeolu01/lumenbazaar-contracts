import { createHash } from "node:crypto";

export class CanonicalConfigError extends Error {}

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  "schemaVersion",
  "admin",
  "maxSessionDurationLedgers",
  "assetPolicies",
]);
const ALLOWED_ASSET_POLICY_KEYS = new Set(["asset", "maxSessionAmount", "assetExposureCeiling"]);
const ADDRESS_PATTERN = /^[GC][A-Z2-7]{55}$/;

function assertAddress(value, label) {
  if (typeof value !== "string" || !ADDRESS_PATTERN.test(value)) {
    throw new CanonicalConfigError(`Invalid Stellar address for "${label}"`);
  }
  return value;
}

function assertPositiveIntString(value, label) {
  if (value === null || value === undefined) {
    throw new CanonicalConfigError(`Missing integer value for "${label}"`);
  }
  const big = BigInt(value);
  if (big <= 0n) {
    throw new CanonicalConfigError(`"${label}" must be a positive integer`);
  }
  return big.toString();
}

export function canonicalizeInitConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new CanonicalConfigError("Initialization configuration must be an object");
  }

  for (const key of Object.keys(config)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      throw new CanonicalConfigError(`Unknown configuration field "${key}"`);
    }
  }

  if (config.schemaVersion !== 1) {
    throw new CanonicalConfigError(`Unsupported schemaVersion "${config.schemaVersion}"`);
  }

  const admin = assertAddress(config.admin, "admin");
  const maxSessionDurationLedgers = Number(
    assertPositiveIntString(config.maxSessionDurationLedgers, "maxSessionDurationLedgers"),
  );
  if (!Number.isSafeInteger(maxSessionDurationLedgers)) {
    throw new CanonicalConfigError("maxSessionDurationLedgers must be a safe integer");
  }

  if (!Array.isArray(config.assetPolicies) || config.assetPolicies.length === 0) {
    throw new CanonicalConfigError("assetPolicies must be a non-empty array");
  }

  const seenAssets = new Set();
  const normalizedPolicies = config.assetPolicies.map((entry, idx) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new CanonicalConfigError(`assetPolicies[${idx}] must be an object`);
    }
    for (const key of Object.keys(entry)) {
      if (!ALLOWED_ASSET_POLICY_KEYS.has(key)) {
        throw new CanonicalConfigError(`Unknown assetPolicy field "${key}"`);
      }
    }
    const asset = assertAddress(entry.asset, `assetPolicies[${idx}].asset`);
    if (seenAssets.has(asset)) {
      throw new CanonicalConfigError(`Duplicate asset "${asset}" in assetPolicies`);
    }
    seenAssets.add(asset);
    return {
      asset,
      maxSessionAmount: assertPositiveIntString(
        entry.maxSessionAmount,
        `assetPolicies[${idx}].maxSessionAmount`,
      ),
      assetExposureCeiling: assertPositiveIntString(
        entry.assetExposureCeiling,
        `assetPolicies[${idx}].assetExposureCeiling`,
      ),
    };
  });

  normalizedPolicies.sort((a, b) => a.asset.localeCompare(b.asset));

  return {
    schemaVersion: 1,
    admin,
    maxSessionDurationLedgers,
    assetPolicies: normalizedPolicies,
  };
}

export function serializeCanonicalInitConfig(config) {
  const canonical = canonicalizeInitConfig(config);
  return JSON.stringify(canonical);
}

export function digestCanonicalInitConfig(config) {
  const bytes = Buffer.from(serializeCanonicalInitConfig(config), "utf8");
  return createHash("sha256").update(bytes).digest("hex");
}
