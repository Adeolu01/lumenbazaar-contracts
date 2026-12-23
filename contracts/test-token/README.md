# Test Token Contract

`test-token` is a local utility contract for LumenBazaar contract tests. It is
not part of the production capped-session payment path.

It implements only the helper surface needed for local tests:

- one-time admin initialization
- admin-only minting
- admin-only authorization revocation and restoration (`revoke_authorization`,
  `restore_authorization`, `is_authorized`), enforced on transfers and mints
- holder-authorized transfers
- owner-authorized allowances (`approve`, `allowance`) and spender-authorized
  `transfer_from`
- balance inspection
- static token metadata

## Transfer event

Each successful `transfer`, including a transfer to the sender, publishes one
[SEP-41](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0041.md)
event, so tests can decode LBT movements the same way they decode Stellar Asset
Contract movements:

| Part | Value |
| --- | --- |
| Topic 0 | `Symbol("transfer")` |
| Topic 1 | `from` address |
| Topic 2 | `to` address |
| Data | `amount` as `i128` |

A rejected transfer (non-positive amount, insufficient balance or missing
authorization) publishes nothing. `mint` publishes no event, so transfer events
alone do not reconstruct balances or supply. Muxed destinations are not
supported. This is test-utility compatibility only, not a claim that LBT is a
complete SEP-41 token.

## Supply conservation

`total_supply` equals the sum of all balances and the sum of successful mints,
never exceeds `mint_ceiling`, and is unchanged by transfers and by rejected
calls. `src/test.rs` checks this after every step of seeded sequences of valid
and boundary `mint` and `transfer` calls, so failures replay from the seed and
step in the assertion message. These properties describe the utility token only
and are not assumptions about production assets.

## Fixed decimals

The token always reports 7 decimals. `set_decimals` rejects every value,
including 7, with `TokenError::InvalidAmount` (3). The existing code is reused
to keep the WASM within its size budget. The call needs no
authorization and changes no balance, supply, ceiling or event, so repeating it
gives the same result. The `testutils` decimal variants reject it the same way
with `MatrixTokenError::DecimalsImmutable` (6) and cannot be reinitialized with
another precision.

This is a utility-only guard for synthetic test assets. It says nothing about
how a production SEP-41 asset behaves, and `upto-session` does not depend on it.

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

## Freeze-state fixture

The `testutils` feature also exports `freeze_fixture::FrozenAccountTokenContract`,
a deterministic frozen-account fixture for synthetic test assets. An admin can
freeze and unfreeze individual accounts; a frozen account cannot send, receive
or be minted to. Freezing never changes a balance or the total supply, repeated
`freeze` or `unfreeze` calls are rejected, and each state transition emits
exactly one event. The fixture is utility-only: it is not part of the default
`test-token` WASM build, the generated specs, or any production contract
assumption, and `TestTokenContract` itself has no freeze behavior.

## Authorization revocation (utility-only)

`revoke_authorization(account)` and `restore_authorization(account)` require the admin and flip a per-account flag, similar to a Stellar Asset Contract authorization flag, for synthetic test assets only. A revoked account cannot send, receive or be minted to (`AccountNotAuthorized`, 7); balances and total supply are never modified by revoking or restoring. Both calls return `true` when the state changed and `false` as a deterministic no-op when it already matched, emitting `AuthorizationRevoked` or `AuthorizationRestored` only on a change. This is not a production compliance control, and the token remains utility-only and must not be deployed to production networks.
