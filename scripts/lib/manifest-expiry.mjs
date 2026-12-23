// Read-only expiry check for testnet deployment manifests. Pure functions: no
// network access, no signer material, and the same inputs give the same report.

export const DEFAULT_MAX_MANIFEST_AGE_DAYS = 90;

const operations = ["upload", "deploy", "initialize"];
const timestampPattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?Z$/;
const dayMs = 86_400_000;

/** Parses a strict UTC timestamp; returns null for anything else, including rolled-over dates. */
export function parseUtcTimestamp(value) {
  const match = typeof value === "string" ? value.match(timestampPattern) : null;
  if (!match) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 19) !== match[1]) return null;
  return time;
}

/**
 * Reports whether a manifest is usable at `asOf`. A manifest expires at its
 * `expiresAt` field when it has one, otherwise `maxAgeDays` after it was issued.
 * Passing `maxAgeDays` explicitly together with `expiresAt` takes the earlier.
 * The expiry instant itself counts as expired.
 */
export function evaluateManifestExpiry(manifest, { asOf, maxAgeDays } = {}) {
  const report = {
    schemaVersion: 1,
    status: "invalid",
    reason: null,
    network: null,
    asOf: null,
    issuedAt: null,
    expiresAt: null,
    expirySource: null,
  };
  const finish = (status, reason) => ({ ...report, status, reason });

  const now = parseUtcTimestamp(asOf);
  if (now === null) return finish("invalid", "invalid_as_of");
  report.asOf = new Date(now).toISOString();
  if (maxAgeDays !== undefined && !(Number.isSafeInteger(maxAgeDays) && maxAgeDays > 0 && maxAgeDays <= 3650)) {
    return finish("invalid", "invalid_max_age");
  }
  if (!isObject(manifest)) return finish("invalid", "manifest_not_object");

  // Local manifests carry `network`; published ones carry `environment`.
  const network = manifest.environment ?? manifest.network;
  if (network !== "testnet") return finish("invalid", "unsupported_network");
  report.network = "testnet";

  const { times, malformed } = issueTimes(manifest);
  if (malformed) return finish("invalid", "malformed_timestamp");
  if (times.length === 0) return finish("invalid", "missing_timestamp");
  const issued = Math.min(...times);
  report.issuedAt = new Date(issued).toISOString();

  let declared = null;
  if (manifest.expiresAt !== undefined) {
    declared = parseUtcTimestamp(manifest.expiresAt);
    if (declared === null) return finish("invalid", "malformed_expiry");
  }
  const aged = issued + (maxAgeDays ?? DEFAULT_MAX_MANIFEST_AGE_DAYS) * dayMs;
  const useDeclared = declared !== null && (maxAgeDays === undefined || declared <= aged);
  const expires = useDeclared ? declared : aged;
  report.expiresAt = new Date(expires).toISOString();
  report.expirySource = useDeclared ? "expiresAt" : "max-age";

  if (expires <= issued) return finish("invalid", "expiry_not_after_issue");
  if (Math.max(...times) > now) return finish("invalid", "issued_in_future");
  return now >= expires ? finish("expired", "expired") : finish("valid", null);
}

/**
 * Submission guard: refuses to act on a manifest whose declared `expiresAt` has
 * passed or is unreadable. Manifests without the field are unaffected.
 */
export function assertManifestNotExpired(manifest, now = new Date()) {
  if (manifest?.expiresAt === undefined) return;
  const expires = parseUtcTimestamp(manifest.expiresAt);
  if (expires === null) {
    throw new Error("Deployment manifest refused: malformed_expiry (expiresAt must be a UTC timestamp)");
  }
  if (now.getTime() >= expires) {
    throw new Error(`Deployment manifest refused: expired at ${new Date(expires).toISOString()}`);
  }
}

// Network evidence dates a published manifest; `generatedAt` dates a local one.
function issueTimes(manifest) {
  const contracts = isObject(manifest.contracts) ? Object.values(manifest.contracts) : [];
  let values = contracts.flatMap((contract) =>
    operations.map((operation) => contract?.[operation]?.createdAt).filter((value) => value !== undefined),
  );
  if (values.length === 0 && manifest.generatedAt !== undefined) values = [manifest.generatedAt];
  const parsed = values.map(parseUtcTimestamp);
  return { times: parsed.filter((time) => time !== null), malformed: parsed.includes(null) };
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
