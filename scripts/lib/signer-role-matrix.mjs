// Which account signs which deployment operation, and whether the network
// receipts agree. Read-only; only public account IDs ever appear in output.

export const SIGNER_ROLES = Object.freeze({
  upload: "deployer",
  deploy: "deployer",
  initialize: "admin",
});

export const SIGNER_ROLE_CONTRACTS = Object.freeze(["upto-session", "test-token", "policy-wallet-example"]);

const accountPattern = /^G[A-Z2-7]{55}$/;
const seedPattern = /(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/;
const hashPattern = /^[a-f0-9]{64}$/;
const testnetPassphrase = "Test SDF Network ; September 2015";

/**
 * Builds the matrix for a local or published testnet manifest.
 *
 * `receipts` maps transaction hash to a network receipt. An operation without
 * one is `unverified`, or `failed` when `requireReceipts` is set. The overall
 * status is `verified` (all rows checked), `declared` (nothing contradicts the
 * manifest but not all rows have receipts) or `failed`.
 */
export function buildSignerRoleMatrix(manifest, { receipts = new Map(), requireReceipts = false } = {}) {
  const failures = [];
  const report = (roles, rows) => ({
    schemaVersion: 1,
    network: failures.includes("unsupported_network") ? null : "testnet",
    status: failures.length || rows.some((row) => row.status === "failed")
      ? "failed"
      : rows.every((row) => row.status === "verified")
        ? "verified"
        : "declared",
    failures,
    roles,
    sharedAccount: roles.deployer !== null && roles.deployer === roles.admin,
    rows,
  });
  const empty = { deployer: null, admin: null };

  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    failures.push("manifest_not_object");
    return report(empty, []);
  }
  // Checked first so a manifest holding a secret seed is never read further.
  if (seedPattern.test(JSON.stringify(manifest))) {
    failures.push("secret_material");
    return report(empty, []);
  }
  if ((manifest.environment ?? manifest.network) !== "testnet") {
    failures.push("unsupported_network");
    return report(empty, []);
  }

  const roles = {};
  for (const role of ["deployer", "admin"]) {
    const account = manifest[role];
    const valid = typeof account === "string" && accountPattern.test(account);
    roles[role] = valid ? account : null;
    if (!valid) failures.push(account === undefined ? `missing_${role}_account` : `invalid_${role}_account`);
  }

  const contracts = manifest.contracts ?? {};
  const names = Object.keys(contracts);
  if (names.length === 0) failures.push("no_contracts");
  if (names.some((name) => !SIGNER_ROLE_CONTRACTS.includes(name))) failures.push("unknown_contract");

  const rows = [];
  for (const contract of SIGNER_ROLE_CONTRACTS.filter((name) => names.includes(name))) {
    for (const [operation, role] of Object.entries(SIGNER_ROLES)) {
      rows.push({
        contract,
        operation,
        role,
        account: roles[role],
        ...checkOperation(contracts[contract]?.[operation], roles[role], receipts, requireReceipts),
      });
    }
  }
  return report(roles, rows);
}

function checkOperation(recorded, account, receipts, requireReceipts) {
  const row = (status, reason, transactionHash = null, observedAccount = null) => ({
    transactionHash,
    observedAccount,
    status,
    reason,
  });
  const hash = recorded?.transactionHash;
  if (hash === undefined || hash === null) return row("failed", "missing_transaction");
  if (typeof hash !== "string" || !hashPattern.test(hash)) return row("failed", "malformed_transaction_hash");
  if (account === null) return row("failed", "missing_role_account", hash);

  const receipt = receipts.get(hash);
  if (!receipt) return row(requireReceipts ? "failed" : "unverified", "missing_receipt", hash);
  if (receipt.transactionHash !== hash || receipt.networkPassphrase !== testnetPassphrase) {
    return row("failed", "receipt_network_mismatch", hash);
  }
  const observed = accountPattern.test(receipt.sourceAccount ?? "") ? receipt.sourceAccount : null;
  if (receipt.status !== "SUCCESS") return row("failed", "receipt_not_successful", hash, observed);
  if (observed !== account) return row("failed", "signer_mismatch", hash, observed);
  return row("verified", null, hash, observed);
}
