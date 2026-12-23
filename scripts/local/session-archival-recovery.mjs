export class SessionArchivalError extends Error {}

const TERMINAL_STATUSES = new Set(["Settled", "Cancelled", "Expired"]);

export function createSessionArchivalFixture() {
  return {
    schemaVersion: 1,
    asset: "CCS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LSSM",
    sessions: [
      { id: "s_open", status: "Open", escrowedAmount: 100n, commitment: "11".repeat(32) },
      { id: "s_settled", status: "Settled", escrowedAmount: 0n, commitment: "22".repeat(32) },
      { id: "s_cancelled", status: "Cancelled", escrowedAmount: 0n, commitment: "33".repeat(32) },
      { id: "s_expired", status: "Expired", escrowedAmount: 0n, commitment: "44".repeat(32) },
    ],
    expectedActiveLiability: 100n,
  };
}

export function restoreArchivedSessionSubset({ fixture, restoreIds }) {
  const byId = new Map(fixture.sessions.map((s) => [s.id, { ...s }]));
  const restored = [];

  for (const id of restoreIds) {
    const entry = byId.get(id);
    if (!entry) {
      throw new SessionArchivalError(`Unknown session id "${id}" in restore footprint`);
    }
    if (TERMINAL_STATUSES.has(entry.status) && entry.escrowedAmount !== 0n) {
      throw new SessionArchivalError(`Terminal session "${id}" must have zero escrowedAmount`);
    }
    restored.push(entry);
  }

  const activeLiability = fixture.sessions
    .filter((s) => s.status === "Open")
    .reduce((acc, s) => acc + s.escrowedAmount, 0n);

  if (activeLiability !== fixture.expectedActiveLiability) {
    throw new SessionArchivalError(
      `Liability mismatch after restore: expected ${fixture.expectedActiveLiability}, got ${activeLiability}`,
    );
  }

  return {
    restoredCount: restored.length,
    restoredIds: restored.map((r) => r.id),
    activeLiability: activeLiability.toString(),
    terminalImmutable: restored
      .filter((r) => TERMINAL_STATUSES.has(r.status))
      .every((r) => r.escrowedAmount === 0n),
  };
}
