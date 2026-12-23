// SPDX-License-Identifier: MIT OR Apache-2.0
import { createHash } from "node:crypto";

export interface EventResumeToken {
  readonly version: 1;
  readonly networkPassphrase: string;
  readonly contractId: string;
  readonly eventSchemaVersion: number;
  readonly ledger: number;
  readonly transactionHash: string;
  readonly eventIndex: number;
}

export function createEventResumeToken(input: Omit<EventResumeToken, "version">): string {
  return Buffer.from(JSON.stringify({ version: 1, ...input })).toString("base64url");
}

export function parseEventResumeToken(encoded: string): EventResumeToken {
  const token = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as EventResumeToken;
  if (token.version !== 1 || !token.networkPassphrase || !token.contractId || token.eventIndex < 0) {
    throw new Error("Invalid event resume token");
  }
  return token;
}

export function resumeTokenDigest(token: EventResumeToken): string {
  return createHash("sha256").update(JSON.stringify(token)).digest("hex");
}
