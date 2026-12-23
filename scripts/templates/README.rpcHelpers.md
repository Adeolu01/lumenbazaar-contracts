<!-- lumenbazaar:rpc-helpers (appended by scripts/generate-bindings.mjs; edit scripts/templates/README.rpcHelpers.md) -->

# RPC helpers

These helpers are read-only support code. They never sign or submit.

## Pagination

`paginateRpc(options)` yields one page per request and
`collectRpcPages(options)` gathers them. You supply `fetchPage`, which adapts an
RPC list method such as `getEvents`, `getTransactions` or `getLedgers`:

```ts
import { Networks, rpc, collectRpcPages } from "upto-session";

const server = new rpc.Server("https://soroban-testnet.stellar.org");
const filters = [{ type: "contract" as const, contractIds: ["C..."] }];

const result = await collectRpcPages({
  networkPassphrase: Networks.TESTNET, // or Networks.STANDALONE
  rpc: server,
  limit: 100, // default 100, at most 200
  maxPages: 20, // default 100, at most 1000
  fetchPage: async ({ cursor, limit }) => {
    const page = await server.getEvents(
      cursor ? { filters, cursor, limit } : { filters, startLedger, limit },
    );
    return { items: page.events, cursor: page.cursor };
  },
});

if (!result.complete) {
  // The page budget ran out. Pass result.nextCursor as `cursor` to continue.
}
```

The scan ends when the RPC returns no cursor, or an empty page with an unchanged
cursor. An empty page with a new cursor continues. Because `getEvents` can keep
advancing its cursor, check `complete` rather than assuming it.

Failures raise `RpcPaginationError` with a `code`:

| Code | Meaning |
| --- | --- |
| `unsupported_network` | Passphrase is not testnet or standalone. No request is made. |
| `network_mismatch` | The RPC serves another network. No page is read. |
| `invalid_configuration` | `limit`, `maxPages` or `cursor` is out of range. |
| `rpc_error` | A request failed. `cause` holds the error and `cursor` the position. |
| `malformed_page` | Items are not an array or exceed `limit`, or the cursor is not a short string. |
| `cursor_stalled` | The RPC repeated a cursor in a way that would repeat results. |

## Retry-After parsing

`parseRetryAfter(value, { nowMs, maxDelayMs })` accepts delay seconds or any of
the three HTTP date formats and returns:

| `status` | Meaning |
| --- | --- |
| `delay` | Wait `delayMs`, then retry. A date in the past gives `0`. |
| `exceeds_limit` | The server asked for more than `maxDelayMs` (default 5 minutes). The real `delayMs` is returned unclamped so you do not retry early. |
| `absent` | No header value. |
| `invalid` | Not a valid value, including negative, fractional or comma-joined input. |

It throws `RangeError` only for invalid options. Retrying a submission is never
implied: a transaction whose outcome is unknown must be resolved by its hash, as
described under safe signer boundaries above.
