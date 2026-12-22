import { createHash } from "node:crypto";

// Verification of the contract spec embedded in the generated TypeScript
// binding against the frozen contract spec (`artifacts/spec/upto-session.json`).
//
// The binding spec digest is SHA-256 over the base64 XDR spec entries exactly as
// they appear in `new ContractSpec([...])`, joined with a single "\n" and sorted
// bytewise (the order `scripts/generate-bindings.mjs` writes them in). Digests are
// lowercase hex.

export const SPEC_HASH_SCHEMA_VERSION = 1;
export const FROZEN_SPEC_PATH = "artifacts/spec/upto-session.json";

const CONTRACT_SPEC_PATTERN = /new ContractSpec\(\[\s*([\s\S]*?)\s*\]\)/;
const ENTRY_PATTERN = /"([A-Za-z0-9+/=]+)"/g;
const SHA256_HEX = /^[0-9a-f]{64}$/;

// Maps the SDK entry discriminants to the kind names used by the frozen spec.
const KIND_BY_SDK_TYPE = {
  scSpecEntryFunctionV0: "function_v0",
  scSpecEntryUdtStructV0: "udt_struct_v0",
  scSpecEntryUdtUnionV0: "udt_union_v0",
  scSpecEntryUdtEnumV0: "udt_enum_v0",
  scSpecEntryUdtErrorEnumV0: "udt_error_enum_v0",
  scSpecEntryEventV0: "event_v0",
};

export class SpecHashError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SpecHashError";
    this.code = code;
  }
}

export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

/** Digest of a text artifact with CRLF normalized so Windows checkouts match CI. */
export function textSha256Hex(bytes) {
  return sha256Hex(Buffer.from(Buffer.from(bytes).toString("utf8").replaceAll("\r\n", "\n"), "utf8"));
}

/**
 * Extracts the encoded spec entries from generated binding source. Fails closed
 * when the array is missing, has unexpected content, is empty, contains
 * non-canonical base64, duplicates, or is not sorted.
 */
export function extractBindingSpecEntries(source) {
  const match = String(source).match(CONTRACT_SPEC_PATTERN);
  if (match === null) {
    throw new SpecHashError("binding_spec_missing", "binding does not contain a ContractSpec array");
  }
  const entries = [...match[1].matchAll(ENTRY_PATTERN)].map((entry) => entry[1]);
  const remainder = match[1].replaceAll(ENTRY_PATTERN, "").replaceAll(/[\s,]/g, "");
  if (entries.length === 0 || remainder.length > 0) {
    throw new SpecHashError("binding_spec_malformed", "ContractSpec array has an unexpected format");
  }
  for (const entry of entries) {
    if (Buffer.from(entry, "base64").toString("base64") !== entry) {
      throw new SpecHashError("binding_spec_malformed", "ContractSpec entry is not canonical base64");
    }
  }
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index - 1] === entries[index]) {
      throw new SpecHashError("binding_spec_malformed", "ContractSpec array has a duplicate entry");
    }
    if (entries[index - 1] > entries[index]) {
      throw new SpecHashError("binding_spec_unsorted", "ContractSpec array is not in canonical sorted order");
    }
  }
  return entries;
}

export function computeBindingSpecHash(entries) {
  return sha256Hex(entries.join("\n"));
}

/** `kind:name` keys for decoded SDK spec entries. */
export function sdkEntryKeys(decodedEntries) {
  return decodedEntries.map((entry) => {
    const kind = KIND_BY_SDK_TYPE[entry.type];
    const bodyKey = Object.keys(entry).find((key) => key !== "type");
    if (kind === undefined || bodyKey === undefined) {
      throw new SpecHashError("binding_spec_malformed", `unsupported spec entry type: ${entry.type}`);
    }
    return `${kind}:${String(entry[bodyKey].name)}`;
  });
}

/** `kind:name` keys for the frozen JSON spec. */
export function frozenEntryKeys(frozenJson) {
  if (!Array.isArray(frozenJson) || frozenJson.length === 0) {
    throw new SpecHashError("frozen_spec_malformed", "frozen spec must be a non-empty array");
  }
  return frozenJson.map((entry) => {
    const kinds = entry !== null && typeof entry === "object" ? Object.keys(entry) : [];
    if (kinds.length !== 1 || typeof entry[kinds[0]]?.name !== "string") {
      throw new SpecHashError("frozen_spec_malformed", "frozen spec entry has an unexpected shape");
    }
    return `${kinds[0]}:${entry[kinds[0]].name}`;
  });
}

export function compareEntryKeys(bindingKeys, frozenKeys) {
  const binding = new Set(bindingKeys);
  const frozen = new Set(frozenKeys);
  return {
    missingFromBinding: [...frozen].filter((key) => !binding.has(key)).sort(),
    extraInBinding: [...binding].filter((key) => !frozen.has(key)).sort(),
  };
}

export function buildSpecHashRecord({ entries, frozenBytes, frozenKeys }) {
  return {
    schemaVersion: SPEC_HASH_SCHEMA_VERSION,
    binding: { entryCount: entries.length, sha256: computeBindingSpecHash(entries) },
    frozenSpec: {
      path: FROZEN_SPEC_PATH,
      entryCount: new Set(frozenKeys).size,
      sha256: textSha256Hex(frozenBytes),
    },
  };
}

/**
 * Verifies a committed record against recomputed values and the entry-name
 * alignment. Returns the list of failures; an empty list means verified.
 */
export function verifySpecHash({ record, entries, bindingKeys, frozenBytes, frozenKeys }) {
  const failures = [];
  if (
    record === null ||
    typeof record !== "object" ||
    record.schemaVersion !== SPEC_HASH_SCHEMA_VERSION ||
    !SHA256_HEX.test(record.binding?.sha256 ?? "") ||
    !SHA256_HEX.test(record.frozenSpec?.sha256 ?? "")
  ) {
    return [{ code: "record_malformed", message: "spec hash record is missing or malformed" }];
  }
  const bindingHash = computeBindingSpecHash(entries);
  if (record.binding.sha256 !== bindingHash || record.binding.entryCount !== entries.length) {
    failures.push({
      code: "binding_hash_mismatch",
      message: `binding spec digest ${bindingHash} does not match recorded ${record.binding.sha256}`,
    });
  }
  const frozenHash = textSha256Hex(frozenBytes);
  if (record.frozenSpec.sha256 !== frozenHash) {
    failures.push({
      code: "frozen_hash_mismatch",
      message: `frozen spec digest ${frozenHash} does not match recorded ${record.frozenSpec.sha256}`,
    });
  }
  const { missingFromBinding, extraInBinding } = compareEntryKeys(bindingKeys, frozenKeys);
  if (missingFromBinding.length > 0 || extraInBinding.length > 0) {
    failures.push({
      code: "spec_misaligned",
      message:
        `binding spec is not aligned with the frozen spec: ` +
        `${missingFromBinding.length} missing from binding, ${extraInBinding.length} not in frozen spec`,
      missingFromBinding,
      extraInBinding,
    });
  }
  return failures;
}
