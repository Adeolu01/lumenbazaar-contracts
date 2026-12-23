// SPDX-License-Identifier: MIT OR Apache-2.0
// Exhaustive SessionStatus decoding.
//
// Maintained as a template and copied into the generated binding by
// scripts/generate-bindings.mjs.
import type { SessionStatus } from "./index.js";

export type SessionStatusName = SessionStatus["tag"];

export const SESSION_STATUSES = Object.freeze([
  "Open",
  "Settled",
  "Cancelled",
  "Expired",
  "Rejected",
] as const) satisfies readonly SessionStatusName[];

// Compile-time guard: the build fails if the contract gains a status that is not listed above.
type UnlistedStatus = Exclude<SessionStatusName, (typeof SESSION_STATUSES)[number]>;
const allStatusesListed: [UnlistedStatus] extends [never] ? true : never = true;
void allStatusesListed;

export type SessionStatusDecodeErrorCode = "malformed" | "unknown_status";

export class SessionStatusDecodeError extends Error {
  readonly code: SessionStatusDecodeErrorCode;

  constructor(code: SessionStatusDecodeErrorCode, message: string) {
    super(message);
    this.name = "SessionStatusDecodeError";
    this.code = code;
  }
}

/**
 * Decodes a generated `SessionStatus` union value (`{ tag, values: undefined }`)
 * into its name. A JSON round trip that drops `values` is accepted.
 *
 * Status values carry no network identity; bind the client to its network with
 * `createValidatedClient` before reading them.
 *
 * @throws {SessionStatusDecodeError} for anything else.
 */
export function decodeSessionStatus(status: unknown): SessionStatusName {
  if (typeof status !== "object" || status === null || Array.isArray(status)) {
    throw new SessionStatusDecodeError("malformed", "Session status must be a tagged object");
  }
  const { tag, values } = status as { tag?: unknown; values?: unknown };
  if (typeof tag !== "string" || values !== undefined) {
    throw new SessionStatusDecodeError("malformed", "Session status must have a string tag and no values");
  }
  const known = SESSION_STATUSES.find((name) => name === tag);
  if (known === undefined) {
    throw new SessionStatusDecodeError("unknown_status", "Unknown session status");
  }
  return known;
}

/** Calls the handler for the status. The type requires one handler per status. */
export function matchSessionStatus<T>(status: unknown, handlers: Record<SessionStatusName, () => T>): T {
  return handlers[decodeSessionStatus(status)]();
}
