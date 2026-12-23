import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateDeploymentManifest } from "../lib/deployment-evidence.mjs";
import { assertManifestNotExpired, evaluateManifestExpiry } from "../lib/manifest-expiry.mjs";
import { buildPublicDeploymentManifest } from "../lib/public-manifest.mjs";
import { buildSignerRoleMatrix, SIGNER_ROLE_CONTRACTS } from "../lib/signer-role-matrix.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const published = JSON.parse(readFileSync(join(repoRoot, "deployments", "testnet-2026-10-20.json"), "utf8"));
const passphrase = "Test SDF Network ; September 2015";
// Synthetic public account IDs.
const deployer = `G${"A".repeat(55)}`;
const admin = `G${"B".repeat(55)}`;
const stranger = `G${"C".repeat(55)}`;

function fixture() {
  let counter = 0;
  const receipts = new Map();
  const operation = (name, sourceAccount) => {
    const transactionHash = String((counter += 1)).padStart(64, "0");
    receipts.set(transactionHash, {
      schemaVersion: 1,
      network: "testnet",
      networkPassphrase: passphrase,
      transactionHash,
      sourceAccount,
      status: "SUCCESS",
      ledger: counter,
      createdAt: "2026-10-01T00:00:00Z",
    });
    return name === "upload" ? { transactionHash, wasmHash: "a".repeat(64) } : { transactionHash };
  };
  const contracts = Object.fromEntries(
    SIGNER_ROLE_CONTRACTS.map((name) => [
      name,
      {
        contractId: `C${"A".repeat(55)}`,
        artifactSha256: "a".repeat(64),
        wasmHash: "a".repeat(64),
        interfaceSha256: "b".repeat(64),
        upload: operation("upload", deployer),
        deploy: operation("deploy", deployer),
        initialize: operation("initialize", admin),
      },
    ]),
  );
  const sourceCommit = "c".repeat(40);
  const manifest = { network: "testnet", generatedAt: "2026-10-01T00:00:00Z", sourceCommit, deployer, admin, contracts };
  return { manifest, receipts };
}

test("expiry uses the earliest evidence and treats the expiry instant as expired", () => {
  const at = (asOf, options) => evaluateManifestExpiry(published, { asOf, ...options });
  const valid = at("2026-10-21T00:00:00Z");
  assert.equal(valid.status, "valid");
  assert.equal(valid.expirySource, "max-age");
  const createdAt = Object.values(published.contracts).flatMap((contract) =>
    ["upload", "deploy", "initialize"].map((operation) => Date.parse(contract[operation].createdAt)),
  );
  assert.equal(valid.issuedAt, new Date(Math.min(...createdAt)).toISOString());
  const before = new Date(Date.parse(valid.expiresAt) - 1).toISOString();
  assert.equal(at(before).status, "valid");
  assert.deepEqual([at(valid.expiresAt).status, at(valid.expiresAt).reason], ["expired", "expired"]);
  assert.deepEqual(at("2026-10-21T00:00:00Z"), valid);
});

test("a declared expiresAt wins unless an explicit max age is earlier", () => {
  const { manifest } = fixture();
  manifest.expiresAt = "2027-06-01T00:00:00Z";
  const run = (options) => evaluateManifestExpiry(manifest, { asOf: "2026-12-01T00:00:00Z", ...options });
  assert.deepEqual([run().status, run().expirySource], ["valid", "expiresAt"]);
  assert.deepEqual([run({ maxAgeDays: 30 }).status, run({ maxAgeDays: 30 }).expirySource], ["expired", "max-age"]);
  assert.equal(run({ maxAgeDays: 3650 }).expirySource, "expiresAt");
});

test("malformed, cross-network and undated manifests fail with explicit reasons", () => {
  const { manifest } = fixture();
  const reason = (value, asOf = "2026-10-02T00:00:00Z", options = {}) =>
    evaluateManifestExpiry(value, { asOf, ...options }).reason;
  assert.equal(reason(null), "manifest_not_object");
  assert.equal(reason({ ...manifest, network: "mainnet" }), "unsupported_network");
  assert.equal(reason({ network: "testnet", contracts: {} }), "missing_timestamp");
  assert.equal(reason({ ...manifest, generatedAt: "2026-02-30T00:00:00Z" }), "malformed_timestamp");
  assert.equal(reason({ ...manifest, expiresAt: "tomorrow" }), "malformed_expiry");
  assert.equal(reason({ ...manifest, expiresAt: "2026-10-01T00:00:00Z" }), "expiry_not_after_issue");
  assert.equal(reason(manifest, "2026-09-30T00:00:00Z"), "issued_in_future");
  assert.equal(reason(manifest, "2026-10-02"), "invalid_as_of");
  assert.equal(reason(manifest, "2026-10-02T00:00:00Z", { maxAgeDays: 0 }), "invalid_max_age");
});

test("submission guard only acts on a declared expiry", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  assert.doesNotThrow(() => assertManifestNotExpired({}, now));
  assert.doesNotThrow(() => assertManifestNotExpired({ expiresAt: "2026-12-02T00:00:00Z" }, now));
  assert.throws(() => assertManifestNotExpired({ expiresAt: "2026-12-01T00:00:00Z" }, now), /expired at/);
  assert.throws(() => assertManifestNotExpired({ expiresAt: "soon" }, now), /malformed_expiry/);
});

test("publishing carries expiresAt only when present and validates it", () => {
  const { manifest, receipts } = fixture();
  const plain = buildPublicDeploymentManifest(manifest, receipts).document;
  assert.ok(!("expiresAt" in plain));
  const dated = buildPublicDeploymentManifest({ ...manifest, expiresAt: "2027-01-01T00:00:00Z" }, receipts).document;
  assert.equal(dated.expiresAt, "2027-01-01T00:00:00Z");
  assert.doesNotThrow(() => validateDeploymentManifest(dated, JSON.stringify(dated), "fixture"));
  const broken = { ...dated, expiresAt: "never" };
  assert.throws(() => validateDeploymentManifest(broken, JSON.stringify(broken), "fixture"), /expiresAt/);
  assert.throws(() => buildPublicDeploymentManifest({ ...manifest, expiresAt: "never" }, receipts), /expiresAt/);
});

test("the matrix is complete, ordered and verified against receipts", () => {
  const { manifest, receipts } = fixture();
  const matrix = buildSignerRoleMatrix(manifest, { receipts, requireReceipts: true });
  assert.equal(matrix.status, "verified");
  assert.equal(matrix.sharedAccount, false);
  assert.deepEqual(
    matrix.rows.map((row) => `${row.contract}:${row.operation}:${row.role}`),
    SIGNER_ROLE_CONTRACTS.flatMap((name) => [
      `${name}:upload:deployer`,
      `${name}:deploy:deployer`,
      `${name}:initialize:admin`,
    ]),
  );
  manifest.contracts = Object.fromEntries(Object.entries(manifest.contracts).reverse());
  assert.deepEqual(buildSignerRoleMatrix(manifest, { receipts, requireReceipts: true }), matrix);
});

test("signer mismatches and receipt problems fail, then recover once corrected", () => {
  const { manifest, receipts } = fixture();
  const hash = manifest.contracts["upto-session"].initialize.transactionHash;
  const good = receipts.get(hash);
  for (const [change, reason] of [
    [{ sourceAccount: stranger }, "signer_mismatch"],
    [{ status: "FAILED" }, "receipt_not_successful"],
    [{ networkPassphrase: "Public Global Stellar Network ; September 2015" }, "receipt_network_mismatch"],
  ]) {
    receipts.set(hash, { ...good, ...change });
    const matrix = buildSignerRoleMatrix(manifest, { receipts });
    assert.equal(matrix.status, "failed");
    assert.deepEqual(matrix.rows.filter((row) => row.status === "failed").map((row) => row.reason), [reason]);
  }
  receipts.delete(hash);
  assert.equal(buildSignerRoleMatrix(manifest, { receipts }).status, "declared");
  assert.equal(buildSignerRoleMatrix(manifest, { receipts, requireReceipts: true }).status, "failed");
  receipts.set(hash, good);
  assert.equal(buildSignerRoleMatrix(manifest, { receipts }).status, "verified");
});

test("malformed manifests fail closed without echoing secrets", () => {
  const { manifest } = fixture();
  const failures = (value) => buildSignerRoleMatrix(value).failures;
  assert.deepEqual(failures(null), ["manifest_not_object"]);
  assert.deepEqual(failures({ ...manifest, network: "mainnet" }), ["unsupported_network"]);
  assert.deepEqual(failures({ ...manifest, admin: undefined }), ["missing_admin_account"]);
  assert.deepEqual(failures({ ...manifest, deployer: "alias" }), ["invalid_deployer_account"]);
  assert.deepEqual(failures({ ...manifest, contracts: {} }), ["no_contracts"]);
  assert.deepEqual(failures({ ...manifest, contracts: { other: {} } }), ["unknown_contract"]);
  const bad = structuredClone(manifest);
  bad.contracts["test-token"] = { upload: { transactionHash: "xyz" } };
  const reasons = buildSignerRoleMatrix(bad).rows.filter((row) => row.contract === "test-token").map((row) => row.reason);
  assert.deepEqual(reasons, ["malformed_transaction_hash", "missing_transaction", "missing_transaction"]);

  const seed = `S${"A".repeat(55)}`;
  const matrix = buildSignerRoleMatrix({ ...manifest, admin: seed });
  assert.deepEqual(matrix.failures, ["secret_material"]);
  assert.ok(!JSON.stringify(matrix).includes(seed));
});

let directory;
before(() => {
  directory = mkdtempSync(join(tmpdir(), "manifest-checks-"));
});
after(() => rmSync(directory, { recursive: true, force: true }));

function cli(script, ...args) {
  return spawnSync(process.execPath, [join(repoRoot, "scripts", "testnet", script), ...args], { encoding: "utf8" });
}

test("dry runs are deterministic, read-only and use distinct exit codes", () => {
  const manifestPath = join(directory, "testnet.json");
  writeFileSync(manifestPath, JSON.stringify(fixture().manifest));
  const original = readFileSync(manifestPath, "utf8");
  const expiry = (asOf) => cli("check-manifest-expiry.mjs", "--dry-run", "--manifest", manifestPath, "--as-of", asOf);

  const first = expiry("2026-10-02T00:00:00Z");
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, expiry("2026-10-02T00:00:00Z").stdout);
  assert.equal(expiry("2027-10-02T00:00:00Z").status, 1);

  const matrix = cli("signer-role-matrix.mjs", "--dry-run", "--manifest", manifestPath);
  assert.equal(matrix.status, 0, matrix.stderr);
  assert.equal(JSON.parse(matrix.stdout).status, "declared");
  assert.equal(cli("signer-role-matrix.mjs", "--manifest", manifestPath, "--require-receipts").status, 1);
  assert.equal(readFileSync(manifestPath, "utf8"), original);

  writeFileSync(join(directory, "broken.json"), "{ private");
  for (const script of ["check-manifest-expiry.mjs", "signer-role-matrix.mjs"]) {
    const broken = cli(script, "--manifest", join(directory, "broken.json"));
    assert.equal(broken.status, 2);
    assert.match(broken.stderr, /REFUSED: Malformed JSON in broken\.json/);
    assert.ok(!broken.stderr.includes("private") && !broken.stderr.includes(directory));
    assert.equal(cli(script, "--submit").status, 2);
  }
});
