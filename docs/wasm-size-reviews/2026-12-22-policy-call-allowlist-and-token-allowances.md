# WASM size review: policy-wallet call allowlist and test-token allowances

## Reason

Two additive, example/utility-only features increase optimized WASM size. Measurements use
Rust 1.93.1, Soroban SDK 28.0.0, Stellar CLI 28.0.0 (`stellar contract build --locked`).

| Contract | Upstream `da66005` bytes | With this change | Delta | Recorded maximum |
| --- | ---: | ---: | ---: | ---: |
| `policy-wallet-example` | 27883 | 31104 | +3221 (+11.6%) | 18036 |
| `test-token` | 3978 | 6876 | +2898 (+72.8%) | 4091 |

- `policy-wallet-example` gains `set_call_allowlist`, `get_call_allowlist`, `check_call_target`,
  `preview_call_target`, `authorize_call` and the `CrossContractCallAuthorized` event (#403).
- `test-token` gains `approve`, `allowance` and `transfer_from` (#405).

The `policy-wallet-example` baseline of 27883 bytes already exceeds the recorded maximum of 18036
bytes before this change, because the recorded budget predates merged features (nonce
authorization, agent policy index, allowed-seller paging, decision commitments). The
`upto-session` build is broken on upstream `da66005` and could not be measured, so its budget is
unchanged by this record.

The upstream baseline for `policy-wallet-example` was measured with only the minimal compile fix
(gating the testutils-only `get_storage_ttl_health` behind `cfg(test)`), since the unmodified tree
does not build to WASM.

## Security impact

Neither contract is part of the production `upto-session` payment path. The new policy-wallet
methods fail closed (no allowlist denies every target) and do not alter payment limits or counters.
The new test-token methods are test-utility behavior only; `scripts/check-test-token-guard.mjs`
still rejects `test-token` in pubnet or production manifests.

## Approval

Pending maintainer approval. This record is evidence for review; it does not change
`artifacts/resource-usage/wasm-size-budget.json`, which maintainers own. A maintainer should either
refresh that budget from fresh measurements or approve this record via
`node scripts/check-wasm-size-budget.mjs --review docs/wasm-size-reviews/2026-12-22-policy-call-allowlist-and-token-allowances.md`.
