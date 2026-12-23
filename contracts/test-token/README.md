# Test Token Contract

`test-token` is a local utility contract for LumenBazaar contract tests. It is
not part of the production capped-session payment path.

It implements only the helper surface needed for local tests:

- one-time admin initialization
- admin-only minting
- holder-authorized transfers
- owner-authorized allowances (`approve`, `allowance`) and spender-authorized
  `transfer_from`
- balance inspection
- static token metadata

Production `upto-session` deployments should use the Stellar Asset Contract for
the configured SEP-41 asset. The token's symbol is LBT; it is a custom
test-only token and is not USDC. `scripts/check-test-token-guard.mjs` rejects
any deployment manifest or release artifact list that includes `test-token`
under a pubnet, production, unknown or missing network label, and runs in CI and
in the testnet WASM release workflow. Local and testnet use is unaffected (see
"Test-token release guard" in `deployments/README.md`). This package exists so workspace tests can exercise
local token behavior without depending on external token state.

The opt-in `testutils` feature also exports an adversarial token harness with
failed-transfer, false-balance, partial-transfer, and nested-callback modes. It
is compiled only for host-side security tests and is not present in the default
test-token WASM build.

## Allowance behavior matrix

The allowance surface exists only so tests can exercise allowance-dependent
flows against a synthetic asset. It is a utility fixture, not a production
asset, and production deployments must use the Stellar Asset Contract. The
behavior is deterministic and covered by `src/allowance_test.rs`:

| Call | Input | Result |
| --- | --- | --- |
| `approve` | `amount < 0` | `InvalidAmount`, nothing stored |
| `approve` | `amount == 0` | clears the allowance; expiration is ignored |
| `approve` | `amount > 0`, `expiration_ledger < current ledger` | `InvalidExpiration`, nothing stored |
| `approve` | `amount > 0`, `expiration_ledger >= current ledger` | stored; replaces any earlier allowance (never adds) |
| `allowance` | none, cleared, spent or expired | `0` |
| `transfer_from` | `amount <= 0` | `InvalidAmount` |
| `transfer_from` | no stored allowance | `InsufficientAllowance` |
| `transfer_from` | `current ledger > expiration_ledger` | `AllowanceExpired` |
| `transfer_from` | `amount > allowance` | `InsufficientAllowance` |
| `transfer_from` | `amount > owner balance` | `InsufficientBalance`; allowance is not consumed |
| `transfer_from` | within allowance and balance | moves funds, decrements the allowance by exactly `amount`, removes it at zero |

`expiration_ledger` is inclusive: an allowance can be spent on that ledger and
reads as `0` on the next. Allowances are keyed by the ordered
`(owner, spender)` pair, so they are directional and isolated from each other.
Every rejected call leaves balances, total supply and the stored allowance
unchanged, and none of these calls can change total supply. The contract emits
no events for allowances.
