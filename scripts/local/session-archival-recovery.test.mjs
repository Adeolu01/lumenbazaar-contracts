import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionArchivalError,
  createSessionArchivalFixture,
  restoreArchivedSessionSubset,
} from "./session-archival-recovery.mjs";

test("persistent session storage archival recovery preserves liability, terminal immutability, and partial/repeated restore (#344)", () => {
  const fixture = createSessionArchivalFixture();

  // Partial restore of active + settled
  const partial = restoreArchivedSessionSubset({
    fixture,
    restoreIds: ["s_open", "s_settled"],
  });
  assert.equal(partial.restoredCount, 2);
  assert.equal(partial.activeLiability, "100");
  assert.equal(partial.terminalImmutable, true);

  // Repeated restore including all 4 statuses (idempotent)
  const fullRepeat = restoreArchivedSessionSubset({
    fixture,
    restoreIds: ["s_open", "s_settled", "s_cancelled", "s_expired", "s_open"],
  });
  assert.equal(fullRepeat.restoredCount, 5);
  assert.equal(fullRepeat.activeLiability, "100");
  assert.equal(fullRepeat.terminalImmutable, true);

  assert.throws(
    () => restoreArchivedSessionSubset({ fixture, restoreIds: ["s_missing"] }),
    SessionArchivalError,
  );
});
