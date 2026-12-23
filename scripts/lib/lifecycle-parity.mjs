export const MAINNET_EQUIVALENCE_DISCLAIMER =
  "Local sandbox versus public testnet lifecycle parity only; makes no mainnet equivalence claim.";

export const SHARED_LIFECYCLE_SCENARIOS = Object.freeze({
  operations: [
    "create_settlement_session",
    "settle_session",
    "create_cancel_session",
    "cancel_session",
    "create_expiry_session",
    "recover_expired_session",
  ],
  rejections: {
    wrong_signer: "authorization_failed",
    over_cap: "Error(Contract, #8 AmountExceedsCap)",
    expired_settlement: "Error(Contract, #4 ExpiredSession)",
    repeated_settle: "Error(Contract, #6 SessionAlreadySettled)",
    repeated_cancel: "Error(Contract, #7 SessionCancelled)",
    cross_session_seller: "authorization_failed",
  },
  terminalStatuses: ["Settled", "Cancelled", "Expired"],
});

function normalizeRejectionResult(result) {
  const text = String(result ?? "");
  if (/Missing signing key|InvalidAction|Unauthorized/i.test(text)) {
    return "authorization_failed";
  }
  const contractErr = /Error\(Contract,\s*#\d+\s+[A-Za-z0-9_]+\)/.exec(text);
  return contractErr ? contractErr[0] : text;
}

function normalizeEvent(event) {
  if (!event || typeof event !== "object") return null;
  const normalized = {
    name: event.name ?? null,
    eventVersion: event.eventVersion ?? null,
  };
  for (const amountField of ["maxAmount", "escrowedAmount", "settledAmount", "refundedAmount"]) {
    if (event[amountField] !== undefined) {
      normalized[amountField] = String(event[amountField]);
    }
  }
  return normalized;
}

/**
 * Strips nondeterministic ledger, transaction hash, timestamp, and CLI invocation
 * metadata while strictly preserving status, amounts, authorization outcomes, and events.
 */
export function normalizeLifecycleTrace(trace) {
  if (!trace || typeof trace !== "object") {
    throw new Error("Lifecycle trace must be an object.");
  }

  const operations = (trace.successfulOperations ?? [])
    .filter((op) => SHARED_LIFECYCLE_SCENARIOS.operations.includes(op.name))
    .map((op) => ({
      name: op.name,
      event: normalizeEvent(op.event),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const rejections = (trace.rejections ?? [])
    .map((rej) => ({
      name: rej.name,
      error: normalizeRejectionResult(rej.result),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const terminalSessions = Object.values(trace.terminalSessions ?? {})
    .map((session) => ({
      status: session.status,
      escrowedAmount: String(session.escrowedAmount),
      settledAmount: String(session.settledAmount),
    }))
    .sort((a, b) => {
      const ka = `${a.status}:${a.settledAmount}:${a.escrowedAmount}`;
      const kb = `${b.status}:${b.settledAmount}:${b.escrowedAmount}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

  const balances = trace.balances
    ? {
        beforeMint: trace.balances.beforeMint ?? {},
        mintedToBuyer: String(trace.balances.mintedToBuyer ?? "0"),
        afterLifecycle: trace.balances.afterLifecycle ?? {},
      }
    : null;

  return {
    operations,
    rejections,
    terminalSessions,
    balances,
  };
}

export function compareLifecycleParity(localTrace, testnetTrace) {
  const normLocal = normalizeLifecycleTrace(localTrace);
  const normTestnet = normalizeLifecycleTrace(testnetTrace);
  const differences = [];

  if (JSON.stringify(normLocal.operations) !== JSON.stringify(normTestnet.operations)) {
    differences.push({
      field: "operations",
      local: normLocal.operations,
      testnet: normTestnet.operations,
    });
  }
  if (JSON.stringify(normLocal.rejections) !== JSON.stringify(normTestnet.rejections)) {
    differences.push({
      field: "rejections",
      local: normLocal.rejections,
      testnet: normTestnet.rejections,
    });
  }
  if (JSON.stringify(normLocal.terminalSessions) !== JSON.stringify(normTestnet.terminalSessions)) {
    differences.push({
      field: "terminalSessions",
      local: normLocal.terminalSessions,
      testnet: normTestnet.terminalSessions,
    });
  }
  if (JSON.stringify(normLocal.balances) !== JSON.stringify(normTestnet.balances)) {
    differences.push({
      field: "balances",
      local: normLocal.balances,
      testnet: normTestnet.balances,
    });
  }

  return {
    equal: differences.length === 0,
    differences,
    disclaimer: MAINNET_EQUIVALENCE_DISCLAIMER,
  };
}
