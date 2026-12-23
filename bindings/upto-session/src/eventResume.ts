// SPDX-License-Identifier: MIT OR Apache-2.0
import { Buffer } from "buffer";
import { sha256Hex } from "./sha256.js";

export interface EventResumeToken {
  readonly version: 1;
  readonly networkPassphrase: string;
  readonly contractId: string;
  readonly eventSchemaVersion: number;
  readonly ledger: number;
  readonly transactionHash: string;
  readonly eventIndex: number;
}

/** Optional identity a decoded token must match before it is trusted. */
export interface EventResumeExpectation {
  readonly networkPassphrase?: string;
  readonly contractId?: string;
  readonly eventSchemaVersion?: number;
}

const BASE64URL = /^[A-Za-z0-9_-]*$/;

// `base64url` is not available in every Buffer polyfill, so the URL-safe
// alphabet is applied explicitly. The output matches Node's `base64url`.
function toBase64Url(text: string): string {
  return Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): string {
  return Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function assertTokenFields(token: Record<string, unknown>): asserts token is Record<string, unknown> & Omit<EventResumeToken, "version"> {
  if (
    typeof token.networkPassphrase !== "string" || token.networkPassphrase.length === 0 ||
    typeof token.contractId !== "string" || token.contractId.length === 0 ||
    typeof token.transactionHash !== "string" || token.transactionHash.length === 0 ||
    !isCount(token.eventSchemaVersion) || !isCount(token.ledger) || !isCount(token.eventIndex)
  ) {
    throw new Error("Invalid event resume token");
  }
}

/** Encodes a resume token. Throws `Error("Invalid event resume token")` for malformed input. */
export function createEventResumeToken(input: Omit<EventResumeToken, "version">): string {
  assertTokenFields({ ...input });
  return toBase64Url(JSON.stringify({ version: 1, ...input }));
}

/**
 * Decodes and validates a resume token. Malformed encodings, unsupported
 * versions and invalid fields throw `Error("Invalid event resume token")`.
 * When `expected` is given, a token for another network, contract or event
 * schema throws `Error("Event resume token does not match the expected deployment")`,
 * so a cross-network token cannot silently resume a different stream.
 */
export function parseEventResumeToken(encoded: string, expected: EventResumeExpectation = {}): EventResumeToken {
  let parsed: unknown;
  try {
    if (typeof encoded !== "string" || !BASE64URL.test(encoded)) throw new Error("encoding");
    parsed = JSON.parse(fromBase64Url(encoded));
  } catch {
    throw new Error("Invalid event resume token");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid event resume token");
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) throw new Error("Invalid event resume token");
  assertTokenFields(record);
  const token: EventResumeToken = {
    version: 1,
    networkPassphrase: record.networkPassphrase,
    contractId: record.contractId,
    eventSchemaVersion: record.eventSchemaVersion,
    ledger: record.ledger,
    transactionHash: record.transactionHash,
    eventIndex: record.eventIndex,
  };
  if (
    (expected.networkPassphrase !== undefined && token.networkPassphrase !== expected.networkPassphrase) ||
    (expected.contractId !== undefined && token.contractId !== expected.contractId) ||
    (expected.eventSchemaVersion !== undefined && token.eventSchemaVersion !== expected.eventSchemaVersion)
  ) {
    throw new Error("Event resume token does not match the expected deployment");
  }
  return token;
}

/** Lowercase hex SHA-256 of the token JSON; works in Node and browsers. */
export function resumeTokenDigest(token: EventResumeToken): string {
  return sha256Hex(JSON.stringify(token));
}
