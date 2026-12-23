# Release Toolchain

## Release version mapping

`artifacts/interface/release-plan.json` records the previous release, intended
release class, and exact independently versioned artifacts. Run
`node scripts/check-release-versions.mjs` before release preparation; CI runs it
on PRs and tags. It checks contract manifests and Cargo.lock, interface and storage
constants, binding package/lock/generator versions, public deployment schema, ABI
classification, migration evidence and changelog presence, with expected/actual
diffs. Historical deployment manifests remain immutable release evidence.

Mapping policy:

- Patch: next crate patch and binding patch; interface/storage remain stable; no new ABI.
- Additive: next crate minor and binding minor; interface/storage remain stable; no breaking ABI.
- Migration: next crate major (next minor before 1.0), binding major, next interface
  version, and matching migration evidence. Storage stays stable or advances once.
- Auxiliary contract crates may stay stable or take one reviewed semver bump.
- Deployment schema stays stable or advances once independently; it does not follow
  crate/interface numbers. Current mapping is crate 0.3.0, interface/storage 3,
  bindings 3.0.0 and deployment schema 2.

Before creating a tag, finalize its exact `## v...` changelog heading and run
`node scripts/check-release-versions.mjs --tag <tag>`. Tag CI reruns this gate;
an Unreleased heading alone is insufficient for a tag. Changing the plan is a
reviewed release decision, not an automatic way to bless arbitrary version drift.

## Deployment logging

CLI subprocess output is piped through `scripts/lib/deployment-logging.mjs` before
logging. Secret-bearing environment variables (SECRET, PRIVATE_KEY, MNEMONIC,
SEED, PASSWORD, TOKEN) and explicit signer values are redacted, including JSON,
URL, and base64 encodings. Never pass signer material as an unconfigured argument.
Raw captured stdout is for internal parsing only; do not log it directly. Public
account IDs, transaction hashes and contract error codes remain diagnostic evidence.
Long word sequences are conservatively treated as possible mnemonic phrases.

## Transaction finality

`pollTransaction` in `scripts/lib/transaction-finality.mjs` is the shared finality
definition used by `fetchReceipt`, and therefore deployment, initialization and
receipt verification. Submission acceptance is not success. NOT_FOUND/PENDING
are nonterminal; SUCCESS/FAILED require an RPC ledger and close timestamp.
EXPIRED requires an explicit inclusive `maxLedger` and a later RPC-observed ledger;
without that evidence the outcome is TIMED_OUT, never guessed expiry. Timeout
and expiry errors retain a structured `.outcome` containing hash, last ledger,
elapsed monotonic time and poll count. RPC errors remain distinct protocol or
transport errors. A poll has both a deadline (120 seconds by default) and an
attempt cap (121); each RPC request receives the remaining time budget. Success
returns network ledger/time and result metadata. Receipt files keep schema 1.
Tests inject RPC fixtures, clock and sleep without making network transactions.

## Bounded RPC retries and timeouts

Deployment and verification scripts share the bounded retry runner in
`scripts/lib/stellar-cli.mjs` (`withBoundedRetry`, `classifyRpcError`, and
`submitTransactionWithRetry`):

- **Error classification**: Retryable transport errors (`ETIMEDOUT`, `ECONNRESET`,
  `ECONNREFUSED`, `EAI_AGAIN`, `ENOTFOUND`, socket hang-ups), timeouts, HTTP
  `408`/`425`/`429`/`5xx`, and transient RPC responses (`TRY_AGAIN_LATER`,
  overloaded/rate-limited) are classified separately from terminal errors.
  Deterministic contract/host errors (`Error(Contract, #...)`, `Error(Auth, ...)`,
  `tx_failed`, simulation failures, invalid XDR, HTTP `400`/`401`/`403`/`404`,
  and passphrase or transaction-identity mismatches) fail immediately without retry.
- **Strict bounds**: Retries use exponential backoff capped by `maxAttempts` (default
  `4`), per-attempt `attemptTimeoutMs` (default `15000`), total `totalTimeoutMs`
  (default `45000`), `initialDelayMs` (`500`), and `maxDelayMs` (`8000`). Each
  attempt's timeout is clamped to the remaining total deadline, and retries stop
  immediately if no budget remains. Overrides can be set via
  `LUMENBAZAAR_RPC_MAX_ATTEMPTS`, `LUMENBAZAAR_RPC_ATTEMPT_TIMEOUT_MS`,
  `LUMENBAZAAR_RPC_TOTAL_TIMEOUT_MS`, `LUMENBAZAAR_RPC_INITIAL_DELAY_MS`, and
  `LUMENBAZAAR_RPC_MAX_DELAY_MS`.
- **Submission identity verification**: Before sending or resending a signed
  transaction, `submitTransactionWithRetry` verifies the immutable signed envelope
  digest and 64-hex transaction hash, and checks RPC `getTransaction` on retries so
  an already-pending or finalized transaction is never blindly resubmitted.

Contract release and audit evidence must use the following exact toolchain:

For credential-free local reproduction, build `Dockerfile.reproducible` and
run it with no secret environment variables or credential mounts. Its base image
is pinned to an immutable `@sha256:...` digest (mutable tags alone are rejected
for release evidence). Its default command performs two clean builds and compares
both WASM hashes and generated contract specs:

```bash
docker build -f Dockerfile.reproducible -t lumenbazaar-repro .
docker run --rm --network=none lumenbazaar-repro
```

| Component | Version | Enforcement |
| --- | --- | --- |
| Rust | 1.93.1 | `rust-toolchain.toml` and CI |
| WASM target | `wasm32v1-none` from Rust 1.93.1 | `rust-toolchain.toml` and CI |
| Soroban SDK | 28.0.0 | Workspace dependency and `Cargo.lock` |
| Stellar CLI | 28.0.0 | CI release archive |
| Node.js | 22.12.0 | CI setup |
| cargo-audit | 0.22.2 | CI install command |
| cargo-deny | 0.20.2 | CI install command and `deny.toml` |
| generated Stellar SDK | 17.2.1 | Binding generator output |

Historical deployments keep the toolchain they recorded. The testnet WASM release workflow
(`.github/workflows/release-testnet-wasm.yml`) rebuilds a manifest's source commit with the Rust
and Stellar CLI versions in that manifest, from archives pinned in `scripts/lib/wasm-release.mjs`.
See "Testnet WASM releases" in `deployments/README.md`.

## Forbidden production unwrap and expect

Production contract code must not call `.unwrap()` or `.expect(...)`. A failed assumption in a
contract should surface as a typed contract error (or an explicit `match` / `ok_or`), never as an
opaque panic. Each production contract crate root carries
`#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]`, and CI runs
`node --test scripts/lib/unwrap-gate.test.mjs` and `node scripts/check-no-production-unwrap.mjs`,
which scan `contracts/**/*.rs` and report violations as `file:line:col: forbidden [unwrap|expect] call`.

The gate ignores:

- comments (`//`, `/* ... */`) and string literals;
- code inside `#[cfg(test)]` items (such as `mod tests { ... }`) and `#[test]` functions;
- test files: `*_test.rs`, `test.rs`, and anything under `tests/`, `benches/` or `fuzz/`.

`.unwrap_or()`, `.unwrap_or_default()` and `.unwrap_or_else()` are allowed.
## Dependency Audit Policy

CI runs `cargo audit --deny warnings`, `cargo deny check licenses bans sources`, and `npm audit --omit=dev`. `cargo-deny` enforces workspace-wide (`all-features = true`, including dev-dependencies) approved SPDX licenses, crates.io-only registries with zero git sources, wildcard bans, and duplicate-version controls in `deny.toml` without duplicating `cargo-audit` advisory output. A Rust advisory or `cargo-deny` exception may be added only when it has a matching, version-pinned record in `audits/dependency-exceptions.json` or `audits/cargo-deny-exceptions.json` with an owner, dependency path, justification/risk statement, planned resolution, and future expiry date. `scripts/check-dependency-exceptions.mjs` fails on expired, duplicate, malformed, unpinned, stale, or undocumented records.

The current `RUSTSEC-2024-0436` exception covers the unmaintained `paste` crate inherited through released Soroban host-side dependencies. It is not a vulnerability report and the package is absent from deployed contract WASM. Contracts maintainers must remove the ignore as soon as a compatible Soroban release removes the dependency, and no later than the recorded recheck date without a fresh review.

The generated TypeScript binding pins Stellar SDK 17.2.1 because the CLI-generated 16.x range resolves Axios versions with published high-severity advisories. Regeneration reapplies the reviewed version so the package cannot silently regress.

## Release SBOM and Build Provenance

`node scripts/generate-provenance.mjs` runs after `stellar contract build` and writes
two machine-readable artifacts under `artifacts/provenance/`:

- `sbom.cdx.json` — a CycloneDX 1.5 document listing every crate in `Cargo.lock`
  (first-party workspace crates plus transitive registry crates) with version,
  registry `purl`, and the recorded registry checksum.
- `build-provenance.json` — binds each released WASM to the source commit, the
  `Cargo.lock` digest, the pinned toolchain identity, the immutable builder
  container image (`builderImage.imageDigest`, `builderImage.imageRef`, and
  `Dockerfile.reproducible` SHA-256), and the artifact SHA-256 and size.

Both local verification (`node scripts/check-provenance.mjs`) and CI
verification (`.github/workflows/ci.yml`) read and enforce the same canonical
`builderImage.imageDigest` field (`sha256:<64-hex>`). Mutable image tags without
an immutable `@sha256:<64-hex>` digest are rejected fail-closed in
`Dockerfile.reproducible`, CLI flags (`--builder-image`,
`--builder-image-digest`), environment variables (`LUMENBAZAAR_BUILDER_IMAGE`,
`LUMENBAZAAR_BUILDER_IMAGE_DIGEST`), and provenance verification. When release
provenance is signed offline with Ed25519 (`--provenance-signature`), the
signature covers the exact bytes of `build-provenance.json`, cryptographically
binding `builderImage.imageDigest` and each artifact's `builderImageDigest`.

`node scripts/check-provenance.mjs` recomputes every digest from the checked-out
source, `Dockerfile.reproducible`, the pinned `rust-toolchain.toml`, and the
built WASM, and exits non-zero when an artifact is missing, a checksum or size
drifts, the lockfile, builder image digest, or toolchain no longer matches, a
mutable image tag is used without a digest, a transitive crate is dropped from
the SBOM, or a built WASM has no provenance entry. Verification is fully offline
and requires no private service.

CI runs the provenance unit tests and both scripts on every pull request and release
build, and uploads `artifacts/provenance` for reviewers. Provenance is supply-chain
evidence that a released artifact matches a reviewed source and toolchain; it does not
replace code review or an external security audit.

## Offline release signatures

Release checksum and provenance metadata are accepted only with Ed25519
signatures from active identities in `release-signers.json`. The registry pins
public keys, validity windows, and revocation state; unknown, expired, or
revoked keys fail closed. Tag workflows verify committed detached signature
metadata under `release-signatures/<tag>/` without contacting a key server.
Private keys are never stored or passed to CI. Maintainers sign the exact file
bytes offline, recording `keyId`, `algorithm`, `artifactSha256`, and a base64
signature in the detached JSON file.

## Resource and Rent Regression Guardrails

`node scripts/report-resource-usage.mjs` runs one native invocation of each lifecycle method
(`create_session`, `settle`, `cancel`, `recover_expired`, `extend_ttl`) and records the Soroban
cost estimate for each. The report separates work that does not touch ledger entries (instruction
and memory counters) from ledger footprint and TTL cost (`write_bytes`, `disk_read_bytes`,
`contract_events_size_bytes`, persistent and temporary rent ledger bytes and bump counts, and the
estimated fee), so a compute regression and a storage/rent regression are distinguishable.

`artifacts/resource-usage/thresholds.json` records the reviewed ceiling for every measured field.
`node scripts/check-resource-budgets.mjs` fails when a lifecycle method is missing from the report,
a measured field is absent, or a field exceeds its reviewed ceiling. Ceilings are the reviewed
native baseline plus headroom; update them only when a change to the measured behaviour is
intentional and reviewed, and record the reviewer, date, and rationale in the file.

Native estimates are deterministic for the pinned SDK but they are **not** a deployment quote:
they measure local host execution, not RPC simulation or live ledger rent on the target network.
Use them for regression tracking, and run RPC simulation before production fee budgeting. The
scheduled native/RPC differential in `docs/native-rpc-differential.md` is the complementary check.

## Binding spec hash verification

`node scripts/verify-binding-spec-hash.mjs` checks that the `ContractSpec` embedded in
`bindings/upto-session/src/index.ts` matches the record in `bindings/upto-session/spec-hash.json`
and is aligned with the frozen spec `artifacts/spec/upto-session.json`.

- The binding digest is SHA-256 over the sorted base64 spec entries joined with `\n`. The frozen spec
  digest is SHA-256 of the file with CRLF normalized to LF.
- Exit `0`: verified. Exit `1`: digest drift, or entries missing from or not in the frozen spec
  (the missing and extra entries are listed). Exit `2`: unreadable or malformed input, including a
  missing, empty, duplicated, unsorted or non-canonical spec array, or a malformed record.
- `--json` prints a machine-readable result. `--write` refreshes the record; it is run by
  `scripts/generate-bindings.mjs`, so regenerate the binding rather than editing the record by hand.
- Decoding entries requires the binding dependencies (`npm --prefix bindings/upto-session ci`).

## Manifest checks before release

Before citing a deployment manifest as release evidence, run both read-only
checks and keep their JSON output with the evidence:

```bash
node scripts/testnet/check-manifest-expiry.mjs --manifest <manifest> --as-of <release time>
node scripts/testnet/signer-role-matrix.mjs --manifest <manifest>
```

See [deployments/README.md](../deployments/README.md) for reasons and exit codes.

## Soroban RPC Protocol Compatibility Matrix (#342)

`scripts/lib/rpc-compatibility.mjs` defines the supported Soroban RPC protocol matrix (`21.x`, `22.x`, `23.x`), distinguishing required methods (`getHealth`, `getLatestLedger`, `simulateTransaction`, `sendTransaction`, `getTransaction`, `getLedgerEntries`, `getEvents`) from optional methods (`getVersionInfo`, `getFeeStats`, `getTransactions`). Deployment mutations fail closed when any required method is missing, while bounded unknown fields in newer responses are ignored safely.

## Content-Addressed Release Artifact Index

`node scripts/generate-release-index.mjs` writes a deterministic, digest-addressed
index (`artifacts/audit-readiness/release-index.json`) covering every required
release role (`wasm`, `spec`, `bindings`, `manifest`, `provenance`, and
`security-evidence`) with `algorithm`, `digest` (SHA-256), `size`, `mediaType`,
and repository-relative `path`. `node scripts/check-release-index.mjs` verifies
deterministic sorting, required role completeness, absence of mutable URLs as sole
identity, and exact byte-for-byte SHA-256 + size integrity before publishing or
consuming a release.
