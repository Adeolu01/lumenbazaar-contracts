// SPDX-License-Identifier: MIT OR Apache-2.0
import { createHash } from "node:crypto";

export interface AuthorizationEntryFixture {
  readonly address: string;
  readonly invocation: string;
  readonly nonce: string;
  readonly signature: string;
}

export function serializeAuthorizationEntry(entry: AuthorizationEntryFixture): string {
  if (!entry.address || !entry.invocation || !entry.nonce || !entry.signature) {
    throw new Error("Authorization entry fields are required");
  }
  return JSON.stringify({ address: entry.address, invocation: entry.invocation, nonce: entry.nonce, signature: entry.signature });
}

export function authorizationEntryDigest(entry: AuthorizationEntryFixture): string {
  return createHash("sha256").update(serializeAuthorizationEntry(entry)).digest("hex");
}
