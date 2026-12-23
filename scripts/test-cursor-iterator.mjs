// Unit tests for generated binding cursor iterator helpers
// (scripts/templates/cursorIterator.ts -> bindings/upto-session/dist/cursorIterator.js).
// Exercises both Node.js and browser-like global environments across empty,
// single-page, multi-page, early-termination, page-bound, and contract-error cases.
//
// Run after building the binding:
//   npm --prefix bindings/upto-session run build
//   node --test scripts/test-cursor-iterator.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const bindings = await import("../bindings/upto-session/dist/index.js");
const {
  CONTRACT_ERROR_CODES,
  ContractError,
  CursorPaginationError,
  DEFAULT_MAX_CURSOR_PAGE_SIZE,
  collectCursorItems,
  isCursorPaginationError,
  iterateCursorItems,
  iterateCursorPages,
  resolveCursorPageLimit,
} = bindings;

const distCursorIteratorPath = fileURLToPath(
  new URL("../bindings/upto-session/dist/cursorIterator.js", import.meta.url),
);

/**
 * Simulates a bounded Soroban cursor endpoint (e.g. `get_agent_policies` or
 * `get_allowed_sellers`), recording every RPC request and enforcing the
 * contract's maximum page size.
 */
function createBoundedCursorRpc(records, { maxPageSize = DEFAULT_MAX_CURSOR_PAGE_SIZE } = {}) {
  const requests = [];
  const fetchPage = async ({ cursor, limit }) => {
    requests.push({ cursor, limit });
    if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) {
      throw new Error(`HostError: Error(Contract, #23) InvalidPageLimit(${limit})`);
    }
    const start = cursor ?? 0;
    if (start > records.length) {
      throw new Error(`HostError: Error(Contract, #25) InvalidCursor(${start})`);
    }
    const end = Math.min(start + limit, records.length);
    return {
      items: records.slice(start, end),
      next_cursor: end < records.length ? end : null,
      total_count: records.length,
    };
  };
  return { fetchPage, requests };
}

async function withRuntimeEnvironment(runtime, fn) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const previousWindow = globalThis.window;
  if (runtime === "browser") {
    globalThis.window = {};
  } else {
    delete globalThis.window;
  }
  try {
    return await fn();
  } finally {
    if (hadWindow) {
      globalThis.window = previousWindow;
    } else {
      delete globalThis.window;
    }
  }
}

test("cursorIterator bundle is browser-safe with zero Node-only imports", () => {
  const source = readFileSync(distCursorIteratorPath, "utf8");
  assert.doesNotMatch(source, /\bfrom\s+["']node:/);
  assert.doesNotMatch(source, /\brequire\s*\(/);
  assert.doesNotMatch(source, /\bprocess\./);
});

for (const runtime of ["node", "browser"]) {
  test(`[${runtime}] handles empty results with a single RPC call`, async () => {
    await withRuntimeEnvironment(runtime, async () => {
      const rpcPages = createBoundedCursorRpc([]);
      const pages = [];
      for await (const page of iterateCursorPages(rpcPages.fetchPage)) {
        pages.push(page);
      }
      assert.equal(rpcPages.requests.length, 1);
      assert.deepEqual(rpcPages.requests[0], {
        cursor: undefined,
        limit: DEFAULT_MAX_CURSOR_PAGE_SIZE,
      });
      assert.equal(pages.length, 1);
      assert.deepEqual(pages[0], {
        items: [],
        cursor: undefined,
        nextCursor: undefined,
        totalCount: 0,
        pageIndex: 0,
        requestedLimit: DEFAULT_MAX_CURSOR_PAGE_SIZE,
      });

      const rpcItems = createBoundedCursorRpc([]);
      const items = await collectCursorItems(rpcItems.fetchPage);
      assert.deepEqual(items, []);
      assert.equal(rpcItems.requests.length, 1);
    });
  });

  test(`[${runtime}] handles single-page results including exact contract max boundary`, async () => {
    await withRuntimeEnvironment(runtime, async () => {
      const records = Array.from({ length: DEFAULT_MAX_CURSOR_PAGE_SIZE }, (_, i) => `item-${i}`);
      const rpc = createBoundedCursorRpc(records);
      const collected = await collectCursorItems(rpc.fetchPage);
      assert.deepEqual(collected, records);
      assert.equal(rpc.requests.length, 1);
      assert.deepEqual(rpc.requests[0], {
        cursor: undefined,
        limit: DEFAULT_MAX_CURSOR_PAGE_SIZE,
      });
    });
  });

  test(`[${runtime}] handles multi-page results and custom domain page adapters`, async () => {
    await withRuntimeEnvironment(runtime, async () => {
      const sellers = Array.from({ length: 7 }, (_, i) => `GSELLER${i}`);
      const requests = [];
      const fetchSellerPage = async ({ cursor, limit }) => {
        requests.push({ cursor, limit });
        const start = cursor ?? 0;
        const end = Math.min(start + limit, sellers.length);
        // Simulate AssembledTransaction<Result<SellerAllowlistPage>>
        return {
          result: new bindings.contract.Ok({
            sellers: sellers.slice(start, end),
            next_cursor: end < sellers.length ? end : undefined,
            total_count: sellers.length,
          }),
        };
      };

      const collected = await collectCursorItems(fetchSellerPage, {
        pageSize: 3,
        maxPageSize: 10,
        extractPage: (page) => ({
          items: page.sellers,
          next_cursor: page.next_cursor,
          total_count: page.total_count,
        }),
      });

      assert.deepEqual(collected, sellers);
      assert.deepEqual(requests, [
        { cursor: undefined, limit: 3 },
        { cursor: 3, limit: 3 },
        { cursor: 6, limit: 3 },
      ]);
    });
  });

  test(`[${runtime}] never requests pages above the contract maximum`, async () => {
    await withRuntimeEnvironment(runtime, async () => {
      assert.equal(resolveCursorPageLimit(undefined, 10), 10);
      assert.equal(resolveCursorPageLimit(5, 10), 5);
      assert.equal(resolveCursorPageLimit(50, 10), 10);
      assert.equal(resolveCursorPageLimit(100, 4), 4);

      const records = Array.from({ length: 13 }, (_, i) => i);
      const rpc = createBoundedCursorRpc(records, { maxPageSize: 4 });
      const collected = await collectCursorItems(rpc.fetchPage, {
        pageSize: 25,
        maxPageSize: 4,
      });

      assert.deepEqual(collected, records);
      assert.equal(rpc.requests.length, 4);
      for (const req of rpc.requests) {
        assert.ok(req.limit >= 1 && req.limit <= 4, `limit ${req.limit} exceeded contract max 4`);
      }
    });
  });

  test(`[${runtime}] early termination performs no extra RPC call`, async () => {
    await withRuntimeEnvironment(runtime, async () => {
      const records = Array.from({ length: 25 }, (_, i) => i);

      // 1. Break on first item of page 1.
      const rpcBreakFirst = createBoundedCursorRpc(records, { maxPageSize: 5 });
      const firstItems = [];
      for await (const item of iterateCursorItems(rpcBreakFirst.fetchPage, {
        pageSize: 5,
        maxPageSize: 5,
      })) {
        firstItems.push(item);
        break;
      }
      assert.deepEqual(firstItems, [0]);
      assert.equal(rpcBreakFirst.requests.length, 1);

      // 2. Break on exact page boundary (last item of page 1).
      const rpcBreakBoundary = createBoundedCursorRpc(records, { maxPageSize: 5 });
      const boundaryItems = [];
      for await (const item of iterateCursorItems(rpcBreakBoundary.fetchPage, {
        pageSize: 5,
        maxPageSize: 5,
      })) {
        boundaryItems.push(item);
        if (boundaryItems.length === 5) {
          break;
        }
      }
      assert.deepEqual(boundaryItems, [0, 1, 2, 3, 4]);
      assert.equal(rpcBreakBoundary.requests.length, 1);

      // 3. Break in page iterator after page 1.
      const rpcBreakPage = createBoundedCursorRpc(records, { maxPageSize: 5 });
      for await (const page of iterateCursorPages(rpcBreakPage.fetchPage, {
        pageSize: 5,
        maxPageSize: 5,
      })) {
        assert.equal(page.pageIndex, 0);
        break;
      }
      assert.equal(rpcBreakPage.requests.length, 1);

      // 4. maxItems narrows final page limit and performs no extra fetch.
      const rpcMaxItems = createBoundedCursorRpc(records, { maxPageSize: 5 });
      const capped = await collectCursorItems(rpcMaxItems.fetchPage, {
        pageSize: 5,
        maxPageSize: 5,
        maxItems: 7,
      });
      assert.deepEqual(capped, [0, 1, 2, 3, 4, 5, 6]);
      assert.deepEqual(rpcMaxItems.requests, [
        { cursor: undefined, limit: 5 },
        { cursor: 5, limit: 2 },
      ]);

      // 5. maxItems: 0 performs zero RPC calls.
      const rpcZero = createBoundedCursorRpc(records, { maxPageSize: 5 });
      assert.deepEqual(await collectCursorItems(rpcZero.fetchPage, { maxItems: 0 }), []);
      assert.equal(rpcZero.requests.length, 0);

      // 6. AbortSignal stops before next page without extra RPC call.
      const controller = new AbortController();
      const rpcAbort = createBoundedCursorRpc(records, { maxPageSize: 5 });
      const seenBeforeAbort = [];
      await assert.rejects(async () => {
        for await (const page of iterateCursorPages(rpcAbort.fetchPage, {
          pageSize: 5,
          maxPageSize: 5,
          signal: controller.signal,
        })) {
          seenBeforeAbort.push(...page.items);
          controller.abort(new Error("caller cancelled"));
        }
      }, /caller cancelled/);
      assert.deepEqual(seenBeforeAbort, [0, 1, 2, 3, 4]);
      assert.equal(rpcAbort.requests.length, 1);
    });
  });

  test(`[${runtime}] surfaces contract cursor, host, and RPC errors with typed metadata`, async () => {
    await withRuntimeEnvironment(runtime, async () => {
      // 1. Thrown known upto-session contract error (SessionNotFound = #5).
      await assert.rejects(
        () =>
          collectCursorItems(async () => {
            throw new Error("Transaction simulation failed: HostError: Error(Contract, #5)");
          }),
        (err) => {
          assert.equal(isCursorPaginationError(err), true);
          assert.equal(err.code, "contract_error");
          assert.equal(err.pageIndex, 0);
          assert.equal(err.decoded?.kind, "contract");
          assert.equal(err.decoded?.code, CONTRACT_ERROR_CODES.SessionNotFound);
          assert.equal(err.decoded?.name, "SessionNotFound");
          return true;
        },
      );

      // 2. Returned AssembledTransaction<Result<Page>> with contract Err on page 2.
      let callCount = 0;
      await assert.rejects(
        () =>
          collectCursorItems(async ({ cursor }) => {
            callCount += 1;
            if (callCount === 1) {
              return {
                result: new bindings.contract.Ok({
                  items: ["a", "b"],
                  next_cursor: 2,
                  total_count: 5,
                }),
              };
            }
            return {
              result: new bindings.contract.Err({ message: "InvalidCursor" }),
            };
          }),
        (err) => {
          assert.equal(err instanceof CursorPaginationError, true);
          assert.equal(err.code, "contract_error");
          assert.equal(err.pageIndex, 1);
          assert.equal(err.cursor, 2);
          assert.match(err.message, /InvalidCursor/);
          return true;
        },
      );

      // 3. Returned Result<Page> directly with known upto-session ContractError.
      await assert.rejects(
        () =>
          collectCursorItems(async () => new bindings.contract.Err(ContractError[2])),
        (err) => {
          assert.equal(isCursorPaginationError(err), true);
          assert.equal(err.code, "contract_error");
          assert.equal(err.decoded?.kind, "contract");
          assert.equal(err.decoded?.name, "Unauthorized");
          return true;
        },
      );

      // 4. Unknown contract error code (e.g. newer contract version #99).
      await assert.rejects(
        () =>
          collectCursorItems(async () => {
            throw new Error("HostError: Error(Contract, #99)");
          }),
        (err) => {
          assert.equal(isCursorPaginationError(err), true);
          assert.equal(err.code, "contract_error");
          assert.equal(err.decoded?.kind, "unknown_contract");
          assert.equal(err.decoded?.code, 99);
          return true;
        },
      );

      // 5. Host error stays classified as host_error.
      await assert.rejects(
        () =>
          collectCursorItems(async () => {
            throw new Error("Error(Budget, ExceededLimit)");
          }),
        (err) => {
          assert.equal(isCursorPaginationError(err), true);
          assert.equal(err.code, "host_error");
          assert.equal(err.decoded?.kind, "host");
          return true;
        },
      );

      // 6. Transport/RPC failure stays classified as rpc_error with original cause preserved.
      const networkErr = new TypeError("fetch failed");
      await assert.rejects(
        () =>
          collectCursorItems(async () => {
            throw networkErr;
          }),
        (err) => {
          assert.equal(isCursorPaginationError(err), true);
          assert.equal(err.code, "rpc_error");
          assert.equal(err.cause, networkErr);
          return true;
        },
      );
    });
  });

  test(`[${runtime}] rejects invalid bounds, stalled cursors, maxPages overflow, and malformed pages`, async () => {
    await withRuntimeEnvironment(runtime, async () => {
      let called = false;
      const neverCalled = async () => {
        called = true;
        return { items: [], next_cursor: null };
      };

      for (const badSize of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await assert.rejects(
          () => collectCursorItems(neverCalled, { pageSize: badSize }),
          (err) => isCursorPaginationError(err) && err.code === "invalid_page_size",
        );
      }
      for (const badMax of [0, -5, 1.2, 4294967296]) {
        await assert.rejects(
          () => collectCursorItems(neverCalled, { maxPageSize: badMax }),
          (err) => isCursorPaginationError(err) && err.code === "invalid_page_bounds",
        );
      }
      for (const badCursor of [-1, 2.5, 4294967296]) {
        await assert.rejects(
          () => collectCursorItems(neverCalled, { cursor: badCursor }),
          (err) => isCursorPaginationError(err) && err.code === "invalid_cursor",
        );
      }
      assert.equal(called, false, "invalid arguments must fail before any RPC call");

      // Stalled numeric cursor (next_cursor <= currentCursor).
      await assert.rejects(
        () =>
          collectCursorItems(async () => ({ items: ["x"], next_cursor: 5 }), {
            cursor: 5,
          }),
        (err) => isCursorPaginationError(err) && err.code === "cursor_stalled",
      );

      // Cyclic opaque string cursor.
      let step = 0;
      await assert.rejects(
        () =>
          collectCursorItems(
            async () => {
              step += 1;
              return { items: [`item-${step}`], next_cursor: step === 1 ? "tok-1" : "tok-0" };
            },
            { cursor: "tok-0" },
          ),
        (err) => isCursorPaginationError(err) && err.code === "cursor_stalled",
      );

      // maxPages cap prevents runaway pagination.
      await assert.rejects(
        () =>
          collectCursorItems(
            async ({ cursor }) => ({ items: [cursor ?? 0], next_cursor: (cursor ?? 0) + 1 }),
            { maxPages: 2 },
          ),
        (err) => isCursorPaginationError(err) && err.code === "max_pages_exceeded",
      );

      // Malformed page response.
      await assert.rejects(
        () => collectCursorItems(async () => ({ notItems: [] })),
        (err) => isCursorPaginationError(err) && err.code === "malformed_page",
      );
    });
  });
}
