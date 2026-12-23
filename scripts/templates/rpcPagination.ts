// SPDX-License-Identifier: MIT OR Apache-2.0
// Hand-written helpers copied into the generated binding by
// scripts/generate-bindings.mjs. Edit this template, not the copy in
// bindings/upto-session/src.
//
// Bounded cursor pagination for read-only Stellar RPC list methods such as
// getEvents, getTransactions and getLedgers. Nothing here signs or submits.
import { SUPPORTED_EVIDENCE_NETWORKS } from "./transactionEvidence.js";

export const DEFAULT_RPC_PAGE_LIMIT = 100;
/** The smallest per-method maximum among the RPC list methods. */
export const MAX_RPC_PAGE_LIMIT = 200;
export const DEFAULT_RPC_MAX_PAGES = 100;
export const MAX_RPC_MAX_PAGES = 1_000;

const MAX_CURSOR_LENGTH = 1_024;

export interface RpcPageRequest {
  /** Absent on the first request of a scan that does not resume. */
  cursor?: string;
  limit: number;
}

export interface RpcPage<T> {
  items: readonly T[];
  /** Cursor for the following page. Absent or empty ends the scan. */
  cursor?: string;
}

export interface RpcPaginationOptions<T> {
  /** Must be the testnet or standalone passphrase; anything else is rejected. */
  networkPassphrase: string;
  /** `rpc.Server` fits. Its network is checked before the first page is read. */
  rpc: { getNetwork(): Promise<{ passphrase: string }> };
  /** Adapts one RPC list call to `RpcPage`. */
  fetchPage(request: RpcPageRequest): Promise<RpcPage<T>>;
  /** Items per request. Default 100, at most 200. */
  limit?: number;
  /** Request budget for this scan. Default 100, at most 1000. */
  maxPages?: number;
  /** Resume from a cursor returned by an earlier scan of the same query. */
  cursor?: string;
}

export interface RpcPageResult<T> {
  items: readonly T[];
  /** Cursor the RPC returned with this page; absent if it returned none. */
  nextCursor?: string;
  /** True when the RPC reported nothing further to read. */
  complete: boolean;
}

export interface CollectedRpcPages<T> {
  items: T[];
  nextCursor?: string;
  /** False means `maxPages` was reached; resume with `nextCursor`. */
  complete: boolean;
  pages: number;
}

export type RpcPaginationErrorCode =
  | "unsupported_network"
  | "network_mismatch"
  | "invalid_configuration"
  | "rpc_error"
  | "malformed_page"
  | "cursor_stalled";

export class RpcPaginationError extends Error {
  readonly code: RpcPaginationErrorCode;
  /** The cursor of the request that failed, for resuming after `rpc_error`. */
  readonly cursor?: string;
  override readonly cause?: unknown;

  constructor(
    code: RpcPaginationErrorCode,
    message: string,
    details: { cursor?: string; cause?: unknown } = {},
  ) {
    super(message);
    this.name = "RpcPaginationError";
    this.code = code;
    this.cursor = details.cursor;
    this.cause = details.cause;
  }
}

function boundedInteger(name: string, value: number | undefined, fallback: number, max: number): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > max) {
    throw new RpcPaginationError("invalid_configuration", `${name} must be an integer from 1 to ${max}`);
  }
  return resolved;
}

function isCursor(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_CURSOR_LENGTH;
}

/**
 * Yields one result per RPC request, in order. An empty page does not end the
 * scan while the RPC keeps advancing the cursor, because getEvents can return
 * empty pages before reaching later matches.
 */
export async function* paginateRpc<T>(
  options: RpcPaginationOptions<T>,
): AsyncGenerator<RpcPageResult<T>, void, undefined> {
  const { networkPassphrase, rpc, fetchPage } = options;
  if (!Object.values(SUPPORTED_EVIDENCE_NETWORKS).includes(networkPassphrase)) {
    throw new RpcPaginationError("unsupported_network", "Only testnet and standalone are supported");
  }
  const limit = boundedInteger("limit", options.limit, DEFAULT_RPC_PAGE_LIMIT, MAX_RPC_PAGE_LIMIT);
  const maxPages = boundedInteger("maxPages", options.maxPages, DEFAULT_RPC_MAX_PAGES, MAX_RPC_MAX_PAGES);
  let cursor = options.cursor;
  if (cursor !== undefined && (!isCursor(cursor) || cursor === "")) {
    throw new RpcPaginationError("invalid_configuration", "cursor must be a non-empty string");
  }

  let actual: unknown;
  try {
    actual = (await rpc.getNetwork()).passphrase;
  } catch (cause) {
    throw new RpcPaginationError("rpc_error", "Could not read the RPC network", { cursor, cause });
  }
  if (actual !== networkPassphrase) {
    throw new RpcPaginationError("network_mismatch", "RPC serves a different network than requested");
  }

  const seen = new Set<string>(cursor === undefined ? [] : [cursor]);
  for (let page = 0; page < maxPages; page += 1) {
    let response: RpcPage<T>;
    try {
      response = await fetchPage(cursor === undefined ? { limit } : { cursor, limit });
    } catch (cause) {
      throw new RpcPaginationError("rpc_error", "RPC page request failed", { cursor, cause });
    }

    if (!response || !Array.isArray(response.items) || response.items.length > limit) {
      throw new RpcPaginationError("malformed_page", "RPC page items are missing or exceed the limit", { cursor });
    }
    const next: unknown = response.cursor;
    if (next !== undefined && !isCursor(next)) {
      throw new RpcPaginationError("malformed_page", "RPC page cursor is not a valid string", { cursor });
    }

    // An unchanged cursor on an empty page is the end of the data. On a page
    // with items, or a return to an older cursor, it would repeat results.
    const unchanged = next !== undefined && next === cursor;
    const complete = !next || (unchanged && response.items.length === 0);
    if (!complete && seen.has(next as string)) {
      throw new RpcPaginationError("cursor_stalled", "RPC repeated a cursor", { cursor });
    }

    yield { items: response.items, nextCursor: next || undefined, complete };
    if (complete) return;
    cursor = next as string;
    seen.add(cursor);
  }
}

/** Reads pages until the RPC is exhausted or `maxPages` is reached. */
export async function collectRpcPages<T>(options: RpcPaginationOptions<T>): Promise<CollectedRpcPages<T>> {
  const collected: CollectedRpcPages<T> = { items: [], complete: false, pages: 0 };
  for await (const page of paginateRpc(options)) {
    collected.items.push(...page.items);
    collected.nextCursor = page.nextCursor;
    collected.complete = page.complete;
    collected.pages += 1;
  }
  return collected;
}
