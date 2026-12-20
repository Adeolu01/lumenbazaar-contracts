// Typed async iterator helpers for bounded Soroban cursor pagination APIs.
//
// Maintained as a template and copied into the generated binding by
// scripts/generate-bindings.mjs. Designed with zero Node-only dependencies so
// consumers can use the same helpers in both Node.js and browser runtimes.

import { decodeContractError, type DecodedContractError } from "./contractErrors.js";

const MAX_U32 = 4294967295;

/**
 * Default contract maximum page size matching bounded Soroban cursor APIs
 * (for example `MAX_POLICY_PAGE_SIZE = 10`).
 */
export const DEFAULT_MAX_CURSOR_PAGE_SIZE = 10;

/**
 * Default upper bound on total pages fetched during a single iteration pass,
 * preventing runaway RPC loops against misbehaving endpoints.
 */
export const DEFAULT_MAX_CURSOR_PAGES = 1000;

/** Standard bounded cursor page returned by a contract query or page adapter. */
export interface CursorPage<TItem, TCursor = number> {
  readonly items: readonly TItem[];
  readonly next_cursor?: TCursor | null;
  readonly total_count?: number;
}

/** Normalized page yielded by `iterateCursorPages`. */
export interface CursorPageResult<TItem, TCursor = number> {
  readonly items: readonly TItem[];
  readonly cursor: TCursor | undefined;
  readonly nextCursor: TCursor | undefined;
  readonly totalCount: number | undefined;
  readonly pageIndex: number;
  readonly requestedLimit: number;
}

/** Arguments passed to a caller-provided page fetcher. */
export interface CursorFetchRequest<TCursor = number> {
  readonly cursor: TCursor | undefined;
  readonly limit: number;
}

/** Structural match for `@stellar/stellar-sdk/contract` `Result<T>`. */
export interface ContractResultLike<T> {
  isOk(): boolean;
  isErr(): boolean;
  unwrap(): T;
  unwrapErr?: () => unknown;
  error?: unknown;
}

/** Structural match for `@stellar/stellar-sdk/contract` `AssembledTransaction<T>`. */
export interface AssembledTransactionLike<T> {
  readonly result: T;
}

/** Supported return shapes from a page fetcher callback. */
export type CursorPageResponse<TPage> =
  | TPage
  | ContractResultLike<TPage>
  | AssembledTransactionLike<TPage | ContractResultLike<TPage>>;

/** Async callback invoking a bounded cursor RPC/contract method for one page. */
export type CursorPageFetcher<TPage, TCursor = number> = (
  request: CursorFetchRequest<TCursor>,
) => Promise<CursorPageResponse<TPage>>;

/** Configuration for cursor page and item iterators. */
export interface CursorIteratorOptions<
  TPage,
  TItem,
  TCursor = number,
> {
  /** Initial cursor to resume from; omit to start from the beginning. */
  readonly cursor?: TCursor;
  /**
   * Requested items per page. Values above `maxPageSize` are clamped to
   * `maxPageSize` so helpers never issue a request above the contract maximum.
   */
  readonly pageSize?: number;
  /**
   * Contract-enforced maximum page size. Defaults to
   * `DEFAULT_MAX_CURSOR_PAGE_SIZE` (10).
   */
  readonly maxPageSize?: number;
  /**
   * Maximum number of pages to fetch before failing closed with
   * `max_pages_exceeded`. Defaults to `DEFAULT_MAX_CURSOR_PAGES` (1000).
   */
  readonly maxPages?: number;
  /**
   * Maximum total items to yield in `iterateCursorItems` / `collectCursorItems`.
   * When set, per-page limits are narrowed to avoid over-fetching past `maxItems`.
   */
  readonly maxItems?: number;
  /** Optional abort signal checked before each RPC page fetch. */
  readonly signal?: AbortSignal;
  /**
   * Maps a domain-specific page struct (such as `{ sellers, next_cursor, total_count }`)
   * to a standard `CursorPage`. Omit when the page already exposes `items`.
   */
  readonly extractPage?: (page: TPage) => CursorPage<TItem, TCursor>;
}

export type CursorPaginationErrorCode =
  | "invalid_page_bounds"
  | "invalid_page_size"
  | "invalid_cursor"
  | "cursor_stalled"
  | "max_pages_exceeded"
  | "malformed_page"
  | "contract_error"
  | "host_error"
  | "rpc_error";

/** Typed error surfaced when cursor validation, pagination safety, or contract calls fail. */
export class CursorPaginationError extends Error {
  readonly code: CursorPaginationErrorCode;
  readonly cursor: unknown;
  readonly pageIndex: number;
  readonly decoded?: DecodedContractError;
  override readonly cause: unknown;

  constructor(
    code: CursorPaginationErrorCode,
    message: string,
    details: {
      cursor?: unknown;
      pageIndex?: number;
      decoded?: DecodedContractError;
      cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = "CursorPaginationError";
    this.code = code;
    this.cursor = details.cursor;
    this.pageIndex = details.pageIndex ?? 0;
    this.decoded = details.decoded;
    this.cause = details.cause;
  }
}

/** Type guard for `CursorPaginationError`. */
export function isCursorPaginationError(error: unknown): error is CursorPaginationError {
  return error instanceof CursorPaginationError;
}

/**
 * Validates `maxPageSize` and `pageSize` and returns a safe page limit in
 * `[1, maxPageSize]`. Never returns a value exceeding `maxPageSize`.
 */
export function resolveCursorPageLimit(
  pageSize: number | undefined,
  maxPageSize: number = DEFAULT_MAX_CURSOR_PAGE_SIZE,
): number {
  if (!Number.isInteger(maxPageSize) || maxPageSize < 1 || maxPageSize > MAX_U32) {
    throw new CursorPaginationError(
      "invalid_page_bounds",
      `maxPageSize must be an integer between 1 and ${MAX_U32}; received ${String(maxPageSize)}`,
    );
  }
  if (pageSize === undefined) {
    return maxPageSize;
  }
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new CursorPaginationError(
      "invalid_page_size",
      `pageSize must be a positive integer; received ${String(pageSize)}`,
    );
  }
  return Math.min(pageSize, maxPageSize);
}

/**
 * Lazily iterates over pages from a bounded cursor API.
 *
 * - Never requests a page size above `maxPageSize`.
 * - Performs no extra RPC call when terminated early (via `break`, `return`, or `AbortSignal`).
 * - Surfaces contract cursor/limit errors with decoded metadata from `decodeContractError`.
 */
export async function* iterateCursorPages<
  TItem,
  TCursor = number,
  TPage = CursorPage<TItem, TCursor>,
>(
  fetchPage: CursorPageFetcher<TPage, TCursor>,
  options: CursorIteratorOptions<TPage, TItem, TCursor> = {},
): AsyncGenerator<CursorPageResult<TItem, TCursor>, void, void> {
  const maxPageSize = options.maxPageSize ?? DEFAULT_MAX_CURSOR_PAGE_SIZE;
  const pageLimit = resolveCursorPageLimit(options.pageSize, maxPageSize);
  const maxPages = validateMaxPages(options.maxPages ?? DEFAULT_MAX_CURSOR_PAGES);
  const maxItems = validateMaxItems(options.maxItems);

  let currentCursor: TCursor | undefined = options.cursor;
  if (currentCursor !== undefined) {
    validateNumericCursor(currentCursor, 0);
  }

  const seenCursors = new Set<TCursor>();
  if (currentCursor !== undefined) {
    seenCursors.add(currentCursor);
  }

  let yieldedItems = 0;

  for (let pageIndex = 0; ; pageIndex++) {
    if (options.signal?.aborted) {
      throw createAbortError(options.signal);
    }
    if (maxItems !== undefined && yieldedItems >= maxItems) {
      return;
    }
    if (pageIndex >= maxPages) {
      throw new CursorPaginationError(
        "max_pages_exceeded",
        `Cursor iteration exceeded maxPages bound (${maxPages})`,
        { cursor: currentCursor, pageIndex },
      );
    }

    const remainingItems = maxItems !== undefined ? maxItems - yieldedItems : undefined;
    const requestedLimit =
      remainingItems !== undefined
        ? Math.min(pageLimit, remainingItems, maxPageSize)
        : Math.min(pageLimit, maxPageSize);

    let rawResponse: CursorPageResponse<TPage>;
    try {
      rawResponse = await fetchPage({
        cursor: currentCursor,
        limit: requestedLimit,
      });
    } catch (error) {
      throw classifyFetchError(error, currentCursor, pageIndex, false);
    }

    const rawPage = unwrapPageResponse(rawResponse, currentCursor, pageIndex);
    const page = normalizePage(rawPage, options.extractPage, currentCursor, pageIndex);
    const nextCursor = page.next_cursor === null ? undefined : page.next_cursor;

    if (nextCursor !== undefined) {
      validateNumericCursor(nextCursor, pageIndex);
      if (isStalledCursor(currentCursor, nextCursor, seenCursors, page.items.length)) {
        throw new CursorPaginationError(
          "cursor_stalled",
          `Cursor failed to advance from ${String(currentCursor)} to ${String(nextCursor)}`,
          { cursor: nextCursor, pageIndex },
        );
      }
      seenCursors.add(nextCursor);
    }

    const items =
      remainingItems !== undefined && page.items.length > remainingItems
        ? page.items.slice(0, remainingItems)
        : page.items;
    yieldedItems += items.length;

    yield {
      items,
      cursor: currentCursor,
      nextCursor,
      totalCount: typeof page.total_count === "number" ? page.total_count : undefined,
      pageIndex,
      requestedLimit,
    };

    if (nextCursor === undefined) {
      return;
    }
    if (maxItems !== undefined && yieldedItems >= maxItems) {
      return;
    }

    currentCursor = nextCursor;
  }
}

/**
 * Lazily iterates over individual items across bounded cursor pages.
 *
 * Breaking out of `for await (const item of iterateCursorItems(...))` closes
 * the underlying page generator immediately without issuing any extra RPC call.
 */
export async function* iterateCursorItems<
  TItem,
  TCursor = number,
  TPage = CursorPage<TItem, TCursor>,
>(
  fetchPage: CursorPageFetcher<TPage, TCursor>,
  options: CursorIteratorOptions<TPage, TItem, TCursor> = {},
): AsyncGenerator<TItem, void, void> {
  const pages = iterateCursorPages<TItem, TCursor, TPage>(fetchPage, options);
  try {
    for await (const page of pages) {
      for (const item of page.items) {
        yield item;
      }
    }
  } finally {
    await pages.return();
  }
}

/**
 * Collects all items yielded by `iterateCursorItems` into an array while
 * preserving page bounds, `maxItems`, `maxPages`, and `AbortSignal` semantics.
 */
export async function collectCursorItems<
  TItem,
  TCursor = number,
  TPage = CursorPage<TItem, TCursor>,
>(
  fetchPage: CursorPageFetcher<TPage, TCursor>,
  options: CursorIteratorOptions<TPage, TItem, TCursor> = {},
): Promise<TItem[]> {
  const collected: TItem[] = [];
  for await (const item of iterateCursorItems<TItem, TCursor, TPage>(fetchPage, options)) {
    collected.push(item);
  }
  return collected;
}

function validateMaxPages(maxPages: number): number {
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new CursorPaginationError(
      "invalid_page_bounds",
      `maxPages must be a positive integer; received ${String(maxPages)}`,
    );
  }
  return maxPages;
}

function validateMaxItems(maxItems: number | undefined): number | undefined {
  if (maxItems === undefined) {
    return undefined;
  }
  if (!Number.isInteger(maxItems) || maxItems < 0) {
    throw new CursorPaginationError(
      "invalid_page_bounds",
      `maxItems must be a non-negative integer; received ${String(maxItems)}`,
    );
  }
  return maxItems;
}

function validateNumericCursor(cursor: unknown, pageIndex: number): void {
  if (typeof cursor === "number" && (!Number.isInteger(cursor) || cursor < 0 || cursor > MAX_U32)) {
    throw new CursorPaginationError(
      "invalid_cursor",
      `Numeric cursor must be an integer between 0 and ${MAX_U32}; received ${String(cursor)}`,
      { cursor, pageIndex },
    );
  }
}

function isStalledCursor<TCursor>(
  currentCursor: TCursor | undefined,
  nextCursor: TCursor,
  seenCursors: ReadonlySet<TCursor>,
  itemCount: number,
): boolean {
  if (seenCursors.has(nextCursor)) {
    return true;
  }
  if (typeof nextCursor === "number") {
    if (typeof currentCursor === "number" && nextCursor <= currentCursor) {
      return true;
    }
    if (currentCursor === undefined && nextCursor === 0 && itemCount === 0) {
      return true;
    }
  }
  return Object.is(currentCursor, nextCursor);
}

function isContractResultLike<T>(value: unknown): value is ContractResultLike<T> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.isOk === "function" &&
    typeof record.isErr === "function" &&
    typeof record.unwrap === "function"
  );
}

function isAssembledTransactionLike<T>(value: unknown): value is AssembledTransactionLike<T> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return "result" in record && !Array.isArray(record.items);
}

function unwrapPageResponse<TPage>(
  response: CursorPageResponse<TPage>,
  cursor: unknown,
  pageIndex: number,
): TPage {
  let candidate: unknown = response;
  if (isAssembledTransactionLike(candidate)) {
    candidate = candidate.result;
  }
  if (isContractResultLike<TPage>(candidate)) {
    if (candidate.isErr()) {
      const errValue =
        typeof candidate.unwrapErr === "function" ? candidate.unwrapErr() : candidate.error;
      throw classifyFetchError(errValue, cursor, pageIndex, true);
    }
    return candidate.unwrap();
  }
  return candidate as TPage;
}

function normalizePage<TPage, TItem, TCursor>(
  rawPage: TPage,
  extractPage: ((page: TPage) => CursorPage<TItem, TCursor>) | undefined,
  cursor: unknown,
  pageIndex: number,
): CursorPage<TItem, TCursor> {
  if (rawPage === null || typeof rawPage !== "object") {
    throw new CursorPaginationError(
      "malformed_page",
      "Cursor page fetcher returned a non-object page",
      { cursor, pageIndex, cause: rawPage },
    );
  }
  const page = extractPage ? extractPage(rawPage) : (rawPage as unknown as CursorPage<TItem, TCursor>);
  if (page === null || typeof page !== "object" || !Array.isArray(page.items)) {
    throw new CursorPaginationError(
      "malformed_page",
      "Cursor page must contain an items array (or supply extractPage)",
      { cursor, pageIndex, cause: rawPage },
    );
  }
  return page;
}

function classifyFetchError(
  error: unknown,
  cursor: unknown,
  pageIndex: number,
  fromContractResultErr: boolean,
): CursorPaginationError {
  if (error instanceof CursorPaginationError) {
    return error;
  }
  const decoded = decodeContractError(error);
  if (decoded.kind === "contract") {
    return new CursorPaginationError(
      "contract_error",
      `Contract cursor query failed with ${decoded.name} (#${decoded.code})`,
      { cursor, pageIndex, decoded, cause: error },
    );
  }
  if (decoded.kind === "unknown_contract") {
    return new CursorPaginationError(
      "contract_error",
      `Contract cursor query failed with contract error #${decoded.code}`,
      { cursor, pageIndex, decoded, cause: error },
    );
  }
  if (decoded.kind === "malformed_contract") {
    return new CursorPaginationError(
      "contract_error",
      `Contract cursor query failed with malformed contract error #${decoded.raw}`,
      { cursor, pageIndex, decoded, cause: error },
    );
  }
  if (fromContractResultErr) {
    const detail = extractResultErrorMessage(error);
    return new CursorPaginationError(
      "contract_error",
      detail
        ? `Contract cursor query returned error: ${detail}`
        : "Contract cursor query returned an error result",
      { cursor, pageIndex, decoded, cause: error },
    );
  }
  if (decoded.kind === "host") {
    return new CursorPaginationError(
      "host_error",
      `Host error during cursor query: Error(${decoded.type}, ${decoded.detail})`,
      { cursor, pageIndex, decoded, cause: error },
    );
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new CursorPaginationError(
    "rpc_error",
    `Cursor query failed: ${detail}`,
    { cursor, pageIndex, decoded, cause: error },
  );
}

function extractResultErrorMessage(error: unknown): string | undefined {
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  if (error !== null && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.length > 0) {
      return record.message;
    }
    if (typeof record.code === "number") {
      return `#${record.code}`;
    }
  }
  return undefined;
}

function createAbortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) {
    return signal.reason;
  }
  const error = new Error("Cursor iteration aborted");
  error.name = "AbortError";
  return error;
}
