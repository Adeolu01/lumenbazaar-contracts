import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const vectorsDir = join(dir, "..", "..", "test-vectors");

const idempotency = JSON.parse(
  readFileSync(join(vectorsDir, "duplicate-event-idempotency.v1.json"), "utf8"),
);
const gapRecovery = JSON.parse(
  readFileSync(join(vectorsDir, "event-ingestion-gap-recovery.v1.json"), "utf8"),
);

test("duplicate event idempotency vectors distinguish exact duplicates, same-ledger distinct events, and terminal immutability (#351)", () => {
  const coveredTypes = new Set();
  const terminalSet = new Set(idempotency.terminalEvents);

  for (const vector of idempotency.vectors) {
    const seenIds = new Set();
    let state = vector.initialState;

    for (const delivery of vector.deliveries) {
      coveredTypes.add(delivery.event_type);
      const eventKey = `${delivery.ledger}:${delivery.tx_hash}:${delivery.event_index}`;

      if (seenIds.has(eventKey)) {
        assert.equal(delivery.expectedOutcome, "deduplicated_noop");
        assert.equal(delivery.expectedStateAfter, state);
        continue;
      }

      seenIds.add(eventKey);
      assert.equal(delivery.expectedOutcome, "applied");
      if (delivery.event_type === "SessionCreated") state = "Open";
      else if (delivery.event_type === "SessionSettled") state = "Settled";
      else if (delivery.event_type === "SessionCancelled") state = "Cancelled";
      else if (delivery.event_type === "SessionRejected") state = "Rejected";
      else if (delivery.event_type === "SessionRecovered") state = "Recovered";

      assert.equal(delivery.expectedStateAfter, state);
      if (terminalSet.has(delivery.event_type)) {
        assert.notEqual(state, "Open");
      }
    }
  }

  for (const required of [
    "SessionCreated",
    "SessionSettled",
    "SessionCancelled",
    "SessionRejected",
    "SessionRecovered",
  ]) {
    assert.ok(coveredTypes.has(required), `Missing lifecycle event coverage: ${required}`);
  }
});

test("event ingestion gap recovery fixtures cover missing event, missing ledger, and truncated tx without duplicates (#350)", () => {
  const gapTypes = new Set(gapRecovery.fixtures.map((f) => f.gapType));
  assert.deepEqual([...gapTypes].sort(), [
    "missing_event",
    "missing_ledger",
    "truncated_transaction",
  ]);

  for (const fixture of gapRecovery.fixtures) {
    const byKey = new Map();
    for (const ev of [...fixture.initialStream, ...fixture.backfillEvents]) {
      const key = `${ev.ledger}:${ev.tx_hash}:${ev.event_index}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          ledger: ev.ledger,
          tx_index: ev.tx_index,
          event_index: ev.event_index,
          sequence: ev.sequence,
          event_type: ev.event_type,
        });
      }
    }

    const merged = [...byKey.values()].sort(
      (a, b) => a.ledger - b.ledger || a.tx_index - b.tx_index || a.event_index - b.event_index,
    );
    assert.deepEqual(merged, fixture.expectedMergedOrder);
  }
});
