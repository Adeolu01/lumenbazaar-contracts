// Offline tests for the RPC pagination and Retry-After helpers shipped in the
// TypeScript binding. Run after building the binding:
//   npm --prefix bindings/upto-session run build
//   node --test scripts/test-binding-rpc-helpers.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const sdk = await import("../bindings/upto-session/dist/index.js");
const {
  DEFAULT_MAX_RETRY_AFTER_MS,
  MAX_RPC_MAX_PAGES,
  MAX_RPC_PAGE_LIMIT,
  Networks,
  RpcPaginationError,
  collectRpcPages,
  paginateRpc,
  parseRetryAfter,
} = sdk;

function scan(pages, overrides = {}) {
  const requests = [];
  const state = { networkCalls: 0 };
  const options = {
    networkPassphrase: Networks.TESTNET,
    rpc: {
      async getNetwork() {
        state.networkCalls += 1;
        return { passphrase: Networks.TESTNET };
      },
    },
    async fetchPage(request) {
      requests.push(request);
      const page = pages[requests.length - 1];
      if (page instanceof Error) throw page;
      return page;
    },
    ...overrides,
  };
  return { options, requests, state };
}

async function rejects(options, code) {
  await assert.rejects(collectRpcPages(options), (error) => {
    assert.ok(error instanceof RpcPaginationError, `expected RpcPaginationError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

test("follows cursors, including through empty pages, until none is returned", async () => {
  const { options, requests } = scan([
    { items: [1, 2], cursor: "a" },
    { items: [], cursor: "b" },
    { items: [3] },
  ], { limit: 2 });

  assert.deepEqual(await collectRpcPages(options), { items: [1, 2, 3], nextCursor: undefined, complete: true, pages: 3 });
  assert.deepEqual(requests, [{ limit: 2 }, { cursor: "a", limit: 2 }, { cursor: "b", limit: 2 }]);
});

test("ends on an empty cursor or an unchanged cursor with no items", async () => {
  const empty = scan([{ items: [1], cursor: "" }]);
  assert.equal((await collectRpcPages(empty.options)).complete, true);

  const unchanged = scan([{ items: [1], cursor: "a" }, { items: [], cursor: "a" }]);
  const result = await collectRpcPages(unchanged.options);
  assert.deepEqual(result, { items: [1], nextCursor: "a", complete: true, pages: 2 });
});

test("reports an exhausted page budget and resumes from the returned cursor", async () => {
  const first = scan([{ items: [1], cursor: "a" }], { maxPages: 1 });
  const partial = await collectRpcPages(first.options);
  assert.deepEqual(partial, { items: [1], nextCursor: "a", complete: false, pages: 1 });

  const second = scan([{ items: [2] }], { cursor: partial.nextCursor });
  assert.equal((await collectRpcPages(second.options)).complete, true);
  assert.deepEqual(second.requests, [{ cursor: "a", limit: 100 }]);
});

test("repeated scans of the same pages give the same result", async () => {
  const pages = [{ items: [1], cursor: "a" }, { items: [2] }];
  assert.deepEqual(await collectRpcPages(scan(pages).options), await collectRpcPages(scan(pages).options));
});

test("requests pages lazily", async () => {
  const { options, requests } = scan([{ items: [1], cursor: "a" }, { items: [2] }]);
  for await (const page of paginateRpc(options)) {
    assert.deepEqual(page.items, [1]);
    break;
  }
  assert.equal(requests.length, 1);
});

test("unsupported networks and bad configuration fail before any RPC call", async () => {
  const cases = [
    [{ networkPassphrase: Networks.PUBLIC }, "unsupported_network"],
    [{ networkPassphrase: Networks.FUTURENET }, "unsupported_network"],
    [{ networkPassphrase: "" }, "unsupported_network"],
    ...[0, -1, 1.5, NaN, MAX_RPC_PAGE_LIMIT + 1].map((limit) => [{ limit }, "invalid_configuration"]),
    ...[0, MAX_RPC_MAX_PAGES + 1].map((maxPages) => [{ maxPages }, "invalid_configuration"]),
    ...["", 7, "x".repeat(1_025)].map((cursor) => [{ cursor }, "invalid_configuration"]),
  ];
  for (const [overrides, code] of cases) {
    const { options, requests, state } = scan([], overrides);
    await rejects(options, code);
    assert.equal(state.networkCalls, 0);
    assert.equal(requests.length, 0);
  }
});

test("accepts the limit boundaries", async () => {
  for (const limit of [1, MAX_RPC_PAGE_LIMIT]) {
    const { options } = scan([{ items: Array(limit).fill(0) }], { limit, maxPages: MAX_RPC_MAX_PAGES });
    assert.equal((await collectRpcPages(options)).items.length, limit);
  }
});

test("a cross-network RPC fails before any page is read", async () => {
  const { options, requests } = scan([], { networkPassphrase: Networks.STANDALONE });
  await rejects(options, "network_mismatch");
  assert.equal(requests.length, 0);
});

test("malformed pages fail closed", async () => {
  for (const page of [undefined, {}, { items: "a" }, { items: [1, 2] }, { items: [], cursor: 5 }, { items: [], cursor: null }]) {
    await rejects(scan([page], { limit: 1 }).options, "malformed_page");
  }
});

test("a repeated or cycling cursor is an error, not an endless or duplicated scan", async () => {
  await rejects(scan([{ items: [1], cursor: "a" }, { items: [2], cursor: "a" }]).options, "cursor_stalled");
  await rejects(scan([{ items: [1], cursor: "a" }, { items: [2], cursor: "b" }, { items: [], cursor: "a" }]).options, "cursor_stalled");
  await rejects(scan([{ items: [1], cursor: "a" }], { cursor: "a" }).options, "cursor_stalled");
});

test("RPC failures keep the cause and the position", async () => {
  const cause = new Error("synthetic outage");
  const { options } = scan([{ items: [1], cursor: "a" }, cause]);
  await assert.rejects(collectRpcPages(options), { code: "rpc_error", cursor: "a", cause });

  const offline = scan([], { rpc: { getNetwork: async () => { throw cause; } } });
  await rejects(offline.options, "rpc_error");
});

const NOW = Date.UTC(2026, 9, 21, 7, 28, 0); // Wed, 21 Oct 2026 07:28:00 GMT
const parse = (value, options) => parseRetryAfter(value, { nowMs: NOW, ...options });
const seconds = (delayMs) => ({ status: "delay", delayMs, source: "delay_seconds" });
const date = (delayMs) => ({ status: "delay", delayMs, source: "http_date" });

test("parses delay seconds up to and beyond the limit", () => {
  assert.deepEqual(parse("0"), seconds(0));
  assert.deepEqual(parse(" \t30 "), seconds(30_000));
  assert.deepEqual(parse("300"), seconds(DEFAULT_MAX_RETRY_AFTER_MS));
  assert.deepEqual(parse("301"), { status: "exceeds_limit", delayMs: 301_000, source: "delay_seconds" });
  assert.deepEqual(parse("9".repeat(400)), { status: "exceeds_limit", delayMs: Number.MAX_SAFE_INTEGER, source: "delay_seconds" });
  assert.deepEqual(parse("1", { maxDelayMs: 0 }), { status: "exceeds_limit", delayMs: 1_000, source: "delay_seconds" });
});

test("parses all three HTTP date formats", () => {
  for (const value of [
    "Wed, 21 Oct 2026 07:29:00 GMT",
    "Wednesday, 21-Oct-26 07:29:00 GMT",
    "Wed Oct 21 07:29:00 2026",
  ]) {
    assert.deepEqual(parse(value), date(60_000), value);
  }
  assert.deepEqual(parse("Sun Nov  1 07:28:00 2026", { maxDelayMs: 2_000_000_000 }), date(11 * 86_400_000));
  assert.deepEqual(parse("Wed, 21 Oct 2026 07:27:00 GMT"), date(0));
  assert.deepEqual(parse("Sunday, 06-Nov-94 08:49:37 GMT"), date(0));
  assert.deepEqual(parse("Wed, 21 Oct 2026 07:28:60 GMT"), date(60_000));
});

test("rejects malformed values without throwing", () => {
  for (const value of [
    "",
    "   ",
    "-1",
    "+1",
    "1.5",
    "1e3",
    "0x10",
    "5, 5",
    "soon",
    "2026-10-21T07:29:00Z",
    "Wed, 21 Oct 2026 07:29:00 UTC",
    "Thu, 21 Oct 2026 07:29:00 GMT",
    "Wed, 31 Feb 2026 07:29:00 GMT",
    "Wed, 21 Oct 2026 24:00:00 GMT",
    "5\n",
    30,
    {},
  ]) {
    assert.deepEqual(parse(value), { status: "invalid" }, String(value));
  }
});

test("reports an absent header and rejects invalid options", () => {
  assert.deepEqual(parse(undefined), { status: "absent" });
  assert.deepEqual(parse(null), { status: "absent" });
  for (const options of [{ nowMs: NaN }, { maxDelayMs: -1 }, { maxDelayMs: 1.5 }, { maxDelayMs: Infinity }]) {
    assert.throws(() => parse("1", options), RangeError);
  }
});

test("reads a standard Headers object value", () => {
  assert.deepEqual(parse(new Headers({ "Retry-After": "2" }).get("retry-after")), seconds(2_000));
  assert.deepEqual(parse(new Headers().get("retry-after")), { status: "absent" });
});

test("built helpers stay browser-compatible and match their templates", () => {
  for (const name of ["rpcPagination", "retryAfter"]) {
    const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const built = read(`../bindings/upto-session/dist/${name}.js`);
    assert.doesNotMatch(built, /from "node:|require\(|\bprocess\.|\bBuffer\b/);
    assert.equal(read(`../bindings/upto-session/src/${name}.ts`), read(`templates/${name}.ts`));
  }
});
