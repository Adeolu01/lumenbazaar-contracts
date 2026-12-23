// SPDX-License-Identifier: MIT OR Apache-2.0
import { sha256Hex } from "./sha256.js";

export interface AuthorizationEntryFixture {
  readonly address: string;
  readonly invocation: string;
  readonly nonce: string;
  readonly signature: string;
}

/**
 * Canonical JSON for an authorization entry fixture. Throws `Error` when any
 * field is missing, empty or not a string, so malformed entries never reach a
 * digest or a submission.
 */
export function serializeAuthorizationEntry(entry: AuthorizationEntryFixture): string {
  for (const field of ["address", "invocation", "nonce", "signature"] as const) {
    if (typeof entry[field] !== "string" || entry[field].length === 0) {
      throw new Error("Authorization entry fields are required");
    }
  }
  return JSON.stringify({ address: entry.address, invocation: entry.invocation, nonce: entry.nonce, signature: entry.signature });
}

/** Lowercase hex SHA-256 of the canonical serialization; works in Node and browsers. */
export function authorizationEntryDigest(entry: AuthorizationEntryFixture): string {
  return sha256Hex(serializeAuthorizationEntry(entry));
}
