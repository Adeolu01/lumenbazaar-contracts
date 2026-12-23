# Changelog

## Unreleased

### Fixed

- Restore the `upto-session` and `policy-wallet-example` build: remove a duplicated `#[contracttype]` attribute, use tuple variants for `AdminRotationStatus`, shorten `get_immutable_session_terms_digest` to `get_session_terms_digest` and `get_open_session_age_distribution` to `get_open_session_age_buckets` to satisfy the 32-character contract function name limit, gate the testutils-only `get_storage_ttl_health` behind `cfg(test)`, and repair merge damage in `policy-wallet-example` tests.
  Compatibility: the renamed methods and the `AdminRotationStatus` shape had never compiled on `develop`, so no deployed interface changes.
  Migration: none.

### Added

- Add a TypeScript declaration strictness gate for the `upto-session` binding support modules
  (`scripts/check-binding-declarations.mjs`, `bindings/upto-session/tsconfig.strict.json`): the
  hand-maintained modules must type-check under `strict`, expose no `any` in emitted `.d.ts` files
  and be re-exported from `dist/index.d.ts`. Failures list file, line and rule and exit non-zero.
  Compatibility: additive tooling; the generated contract client and the public contract interface
  are unchanged. Migration: none.

- Make the binding hashing helpers browser-safe: `authorizationEntryDigest` and `resumeTokenDigest`
  no longer import `node:crypto` and use the new `sha256Hex` helper (Stellar SDK pure-JS hash), with
  digests byte-identical to the previous output. `parseEventResumeToken` now accepts an optional
  `EventResumeExpectation` and rejects malformed, unsupported or cross-network tokens with an
  `Error`; `createEventResumeToken` validates its input. The support modules are now generator
  templates, so `scripts/generate-bindings.mjs` reproduces them and their exports.
  Compatibility: additive exports (`sha256Hex`, `EventResumeExpectation`); stricter validation may
  reject previously accepted malformed resume tokens or authorization entries with non-string fields.
  Migration: none for well-formed inputs.

- Add a fail-closed cross-contract call allowlist to `policy-wallet-example`: owner-managed
  `set_call_allowlist`, read-only `get_call_allowlist`, `check_call_target` and `preview_call_target`,
  agent-authorized `authorize_call`, the `CrossContractCallAuthorized` event, the
  `CallTargetNotAllowed` and `InvalidCallAllowlist` errors and the `CallTargetNotAllowed` denial
  reason. Revoking a policy clears the agent's allowlist.
  Compatibility: additive methods, event, errors and enum variants; existing payment authorization
  semantics and `SpendingPolicy` layout are unchanged.
  Migration: none.

- Add `approve`, `allowance` and `transfer_from` to the `test-token` utility with the documented
  allowance behavior matrix, plus the `AllowanceValue` type and the `InsufficientAllowance`,
  `AllowanceExpired` and `InvalidExpiration` errors. Utility-only; not part of production payment paths.
  Compatibility: additive methods and errors; existing `test-token` methods are unchanged.
  Migration: none.

- Add `scripts/verify-binding-spec-hash.mjs`, which verifies the contract spec embedded in the generated `upto-session` TypeScript binding against a committed digest record (`bindings/upto-session/spec-hash.json`) and the frozen spec (`artifacts/spec/upto-session.json`). It exits 1 on digest drift or entry misalignment and 2 on malformed input; `generate-bindings.mjs` now rewrites the record.
  Compatibility: additive binding tooling and one new package file; the generated client API and contract interfaces are unchanged.
  Migration: none. Regenerate bindings with `node scripts/generate-bindings.mjs` to refresh the record.

- Add Node and browser-compatible optional-field compatibility tests for the generated `upto-session` binding (`scripts/test-binding-optional-fields.mjs`), pinning null, undefined and omitted encoding, integer and byte boundaries, and pre-submission rejection of malformed values.
  Compatibility: tests only; binding behavior is unchanged.
  Migration: none.

- Add a `testutils`-only frozen-account fixture (`test-token::freeze_fixture`) and a native asset rejection test suite for `policy-wallet-example`.
  Compatibility: test fixtures, tests and documentation only; contract interfaces, specs and WASM are unchanged.
  Migration: none.

- Publish a SEP-41 `transfer` event from successful `test-token` transfers and add seeded
  supply conservation tests (#409, #410).
  Compatibility: utility token only; method signatures, errors and storage are unchanged, and
  the contract spec gains the `Transfer` event.
  Migration: none; redeploy a local or testnet `test-token` to receive events.

- Add bounded RPC cursor pagination (`paginateRpc`, `collectRpcPages`) and `parseRetryAfter`
  helpers to the `upto-session` TypeScript binding (#420, #421).
  Compatibility: additive binding exports; the public contract interface is unchanged.
  Migration: none.

- Add `set_decimals` to the utility-only `test-token` and its decimal variants; it always rejects the request.
  Compatibility: additive test-only method; production contracts and balances are unaffected.
  Migration: none.

- Add event discriminant helpers (`decodeContractEvent`, `CONTRACT_EVENTS`) and an exhaustive `SessionStatus` decoder to the `upto-session` binding.
  Compatibility: additive TypeScript exports; the contract interface is unchanged.
  Migration: none.

- Stamp generated `upto-session` binding sources with the workspace SPDX license and check it in CI.
  Compatibility: adds a header comment, a `license` package field and `sourceLicense` exports.
  Migration: none.

- Add binding subpath entry points (`upto-session/errors`, `/session-id`, `/usage-receipt`, `/simulation`, `/transaction-evidence`, `/client-validation`, `/export-matrix`) with `BINDING_EXPORT_MATRIX` and `resolveBindingEntryPoint`, checked by a browser and Node tree-shaking import smoke test.
  Compatibility: additive; the root import and contract interface are unchanged.
  Migration: none.

- Add CommonJS builds and per-format type declarations for every binding entry point.
  Compatibility: `require("upto-session")` now loads a CommonJS build instead of the ES module; `instanceof` checks do not cross the two formats.
  Migration: use one module format per process.

- Add read-only deployment manifest expiry validation (`scripts/testnet/check-manifest-expiry.mjs`) and an optional `expiresAt` manifest field; initialize and verify refuse a manifest whose declared `expiresAt` has passed.
  Compatibility: manifests without `expiresAt` behave as before; deployed contracts unchanged.
  Migration: none.

- Add a read-only deployment manifest signer role matrix (`scripts/testnet/signer-role-matrix.mjs`) that checks operation signers against network receipts.
  Compatibility: additive deployment tooling; deployed contracts unchanged.
  Migration: none.

- Add owner recovery to `policy-wallet-example`: `set_recovery_guardian`, `clear_recovery_guardian`, `initiate_owner_recovery`, `cancel_owner_recovery`, `complete_owner_recovery`, `get_recovery_guardian` and `get_owner_recovery` with a delayed, owner-cancellable, expiring handover (#400).
  Compatibility: additive methods, types, events and error codes 26-32; existing owner rotation is unchanged.
  Migration: none.

- Add `emergency_revoke_all` and `get_emergency_epoch` to `policy-wallet-example`, invalidating every agent policy in constant time with an explicit `EmergencyRevoked` error and `PolicyDenialReason` (#401).
  Compatibility: additive; policies granted before any emergency revoke behave as before, and a new `PolicyDenialReason` variant is appended.
  Migration: none.

- Add a per-agent daily authorization footprint budget to `policy-wallet-example` (`set_footprint_budget`, `get_footprint_budget`, `daily_footprint`, `FootprintBudgetExceeded`) (#402).
  Compatibility: additive; the default budget equals the maximum a valid policy can reach, so existing behavior is unchanged until the owner lowers it.
  Migration: none.

- Add admin-only `revoke_authorization`, `restore_authorization` and `is_authorized` to the utility-only `test-token`, enforced on `transfer` and `mint` with `TokenError::AccountNotAuthorized` (#406).
  Compatibility: additive methods, error code 7 and events; accounts are authorized by default so existing flows are unchanged.
  Migration: none.

- Add read-only deployment account and network preflight command (`scripts/testnet/preflight-testnet.mjs`) reporting configuration, network, funding, and artifact readiness before build or deployment.
  Compatibility: additive deployment tooling; deployed contracts unchanged.
  Migration: none.

- Snapshot exact root and nested authorization trees for all public mutations in `artifacts/interface/authorization-trees.json` with test coverage asserting unauthorized calls produce zero state change.
  Compatibility: test fixtures only; contract interfaces unchanged.
  Migration: none.

- Add panic-free regression test harness exercising every Result-returning public entrypoint with boundary, malformed, and wrong-state inputs.
  Compatibility: test suites and security documentation only.
  Migration: none.

- Forbid unwrap and expect calls in production contract modules via clippy deny lints and repository source gate (`scripts/check-no-production-unwrap.mjs`).
  Compatibility: internal implementation refactoring; contract interfaces unchanged.
- Add deterministic cursor pagination `get_agent_policies` and per-agent policy index to
  `policy-wallet-example` with bounded page sizes and strict agent isolation.
  Compatibility: additive read-only query; existing policy evaluation is unchanged.
  Migration: none.

- Add versioned, domain-separated `get_policy_configuration_digest` query to `policy-wallet-example`
  fingerprinting wallet owner, agent, limits, validity windows, and allowlists.
  Compatibility: additive read-only query; existing policy evaluation is unchanged.
  Migration: none.

- Add bounded, read-only `preview_recover_expired_batch` query to `upto-session` with
  per-session recoverability and refund metadata matching batch recovery behavior.
  Compatibility: additive read-only query; existing recovery execution is unchanged.
  Migration: none.

- Add policy active-window status query (`get_policy_status`) in `policy-wallet-example`
  reporting whether a policy is pending, active, expired, or revoked at the current ledger
  sequence, with the active ledger window and next transition boundary.
  Compatibility: additive method and return types (`PolicyStatus`, `PolicyActiveWindowStatus`);
  existing authorization semantics are unchanged.
  Migration: none.

- Add pending administrator rotation status query (#243).
  Compatibility: additive method and result type; existing admin and admin rotation queries are unchanged.
  Migration: none.

- Add seller exposure headroom query (#242).
  Compatibility: additive method and result type; existing seller exposure ceiling and exposure queries are unchanged.
  Migration: none.

- Add buyer exposure headroom query (#241).
  Compatibility: additive method and result type; existing buyer exposure ceiling and exposure queries are unchanged.
  Migration: none.

- Add asset exposure headroom query (#240).
  Compatibility: additive method and result type; existing exposure ceiling and liability queries are unchanged.
  Migration: none.

- Add typed transaction evidence helpers to the TypeScript binding
  (`createSessionWithEvidence`, `settleWithEvidence`, `cancelWithEvidence`,
  `extendTtlWithEvidence`) that sign through an injected signer, confirm through RPC and
  return confirmed, failed or pending evidence with RPC-reported hashes and ledgers.
  Compatibility: additive binding exports; generated client methods are unchanged.
  Migration: none.

- Add Rust-generated, versioned backend encoding compatibility vectors
  (`artifacts/backend-handoff/encoding-vectors.v1.json`) with a TypeScript verifier and a
  compatibility lock that requires a new version for any encoding change.
  Compatibility: test and handoff artifacts only; contract encoding is unchanged.
  Migration: none.

- Add a reproducible testnet WASM release workflow that rebuilds a deployment manifest's
  source commit with its recorded toolchain, verifies every recorded SHA-256 and publishes
  machine-readable checksums for signed `testnet-wasm-*` tags.
  Compatibility: release tooling only; deployment manifests are unchanged.
  Migration: none.

- Add bounded, read-only session queries with ordered found/missing results and preserved
  duplicate IDs. Compatibility: additive method and result types; existing session and
  error definitions are unchanged. Migration: none beyond the planned v3 release.
- Document the immutable replacement-deployment migration procedure, storage lifecycle and
  missing-state policy (rules SR-1 to SR-10 with boundary tests), policy-wallet invariant
  properties, and bounded fuzz targets with a seeded CI corpus. No contract source, interface,
  storage layout, or deployment manifest changes; `policy-wallet-example` gains a `proptest`
  dev-dependency only.
  Compatibility: none; tests and documentation only.
  Migration: none; replacements follow [deployment migration](docs/deployment-migration.md).

### Security

- Reject the LBT `test-token` in deployment manifests and release artifact lists under
  pubnet, production, unknown or missing network labels, and reject text that presents
  LBT as USDC. Compatibility: local and testnet manifests and tooling are unchanged.
  Migration: none.

### Breaking

- Reconcile the unreleased v3 generated interface with merged contract source, including
  administrative reason commitments and the completed feature definitions.
  Compatibility: breaking for consumers of stale unreleased v3 bindings; released v2
  deployments retain their original contract IDs and error meanings.
  Migration: [v2-to-v3 replacement routing](artifacts/interface/migrations/v2-to-v3.json).

### Fixed

- Fix `npm run build` for the `upto-session` bindings, which failed on missing `node:crypto` and
  `Buffer` types and a missing `message` on rate-limited RPC errors, and remove an `any` from the
  public `AssembledLike.parseResultXdr` declaration (now `xdr.ScVal`).
  Compatibility: type-level tightening of one parameter; runtime behavior unchanged.
  Migration: none.

- Restore the `policy-wallet-example` WASM build and the production unwrap gate on `develop`: gate
  the testutils-only `get_storage_ttl_health` query behind `cfg(test)` (it is not part of the frozen
  spec) and replace five production `unwrap()` calls with fallible handling. Regenerate
  `artifacts/spec/policy-wallet-example.json`, which had drifted from the source.
  Compatibility: no change to the previously frozen production interface other than the additive
  methods listed above and the spec catching up with already-merged methods.
  Migration: none.

- Decrement per-buyer active exposure in `reduce_session_cap` alongside escrow liability and
  per-seller exposure, and return `ContractError::SessionNotFound` when querying
  `get_terminal_evidence` for an unknown session.
  Compatibility: Preserve the public contract ABI, storage layout, and error variants; callers
  reading `get_buyer_exposure` or handling missing sessions now observe consistent state and
  `SessionNotFound` (`#5`).
  Migration: No contract reinitialization or state migration is required.

- Bind `idempotencyKey` in the TypeScript `deriveSessionId` helper so it matches the
  contract's v3 session ID preimage. Compatibility: `SessionIdInputV3` now requires
  `idempotencyKey`; IDs derived without it never matched the contract. Migration: pass the
  32-byte idempotency key used for `create_session`.

- Optimize release WASM for size with link-time optimization, one codegen unit and
  stripped compiler symbols, retaining checked arithmetic and all contract APIs.
  Compatibility: contract behavior, storage and wire interfaces are unchanged.
  Migration: none; the existing WASM size limits remain unchanged.

- Repair SDK conformance test registration, authorization probes, and decimal fixtures,
  and preserve handwritten binding helpers and tests during generation.
  Compatibility: test and generation tooling only; contract behavior is unchanged.
  Migration: none.

- Refresh stale resource and WASM budgets from the restored merged-feature build,
  retaining existing percentage headroom and documenting every changed ceiling.
  Compatibility: no additional wire change; proposed budgets require maintainer review.
  Migration: none; see [budget proposal](docs/wasm-size-reviews/2026-10-22-merged-features.md).

- Repair interrupted merged contract definitions, restore interleaved regression tests,
  and assign unique codes to unreleased error additions while preserving published codes.
  Compatibility: existing checked-in error meanings retained; new feature errors are additive.
  Migration: none for existing deployments; see [validation repairs](docs/validation-repairs.md).

### Security

- Redact signer material and configured secret values from CLI diagnostics and dry-run logs.
  Compatibility: no contract interface change. Migration: none.

### Fixed

- Bound transaction finality polling by deadline and attempt budget, preserving distinct
  success, failure, expiry and timeout evidence. Compatibility: receipt schema unchanged.
  Migration: none.

### Added

- Check explicit release-version mappings across contract crates, bindings, interface,
  storage and deployment schema before tagging. Compatibility: tooling only. Migration: none.

- Require categorized release notes for contract-facing diffs and migration references for
  breaking ABI changes. Compatibility: tooling only. Migration: none.

- Require a positive maximum session amount for every supported asset.
- Enforce asset caps before buyer authorization and escrow transfer.
- Add authenticated cap updates, a public cap query, and versioned update events.
- Add two-step administrator proposal, acceptance, cancellation, expiry, and query behavior.
- Preserve the current administrator's exclusive privileges until explicit acceptance.
- Add a supported-asset escrow liability query for custody reconciliation.
- Require positive per-asset and per-buyer aggregate exposure ceilings, enforce them before buyer authorization, and release them on every terminal path.
- Add a read-only, authorization-free per-asset solvency snapshot query.
- Add owner-authorized policy revocation to the example policy wallet.
- Add branch, review, ownership, release, and emergency-change governance.
- Generate sanitized, deterministic public deployment manifests from network receipts with an
  allowlist and a pre-write secret scan.
- Publish live on-ledger wrong-seller, wrong-buyer, over-cap, and expiry-boundary rejection evidence
  on testnet.
- Verify every published testnet transaction against Horizon in a scheduled, PR-independent workflow.
- Add admin-authorized `activate_asset` for onboarding a reviewed asset after initialization, with errors 36 to 38 for duplicate, deprecated, and over-limit assets.
- Make `remove_asset` delete the asset's cap, zero liability record, and entry in the configured asset order; hide stale entries from earlier removals.
- Add the read-only, versioned `get_asset_policy` lifecycle query.
- Add typed TypeScript contract error decoding (`decodeContractError`, `CONTRACT_ERROR_CODES`) with a generation-time drift check against the interface fixture.
- Add deterministic ledger-boundary tests for config, sequence, session, and liability TTL and document the boundary semantics.
- Add state-transition and cap-invariant property tests with documented reproducible seeds.
- Add an opt-in live testnet lifecycle smoke runner that emits a sanitized JSON report, plus an offline test suite and report checker.

## v0.2.0-testnet.20261007

- Publish escrow-funded `upto` session version 2 with cancellation and expiry recovery.
- Publish reproducible WASM, generated bindings/interface, deployment evidence, and lifecycle proof.
