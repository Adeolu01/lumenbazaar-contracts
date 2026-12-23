import assert from "node:assert/strict";
import test from "node:test";
import {
  MissingObservedEvidenceError,
  evaluateResourceVariance,
} from "./resource-variance.mjs";

const BASE_SIMULATED = {
  cpu: 1_000_000,
  memory: 100_000,
  reads: 10,
  writes: 10,
  fee: 10_000,
};

test("resource variance passes on normal drift and exact threshold boundary (#340)", () => {
  // Normal 5% drift
  const normal = evaluateResourceVariance({
    entrypoint: "create_session",
    simulated: BASE_SIMULATED,
    observed: {
      cpu: 1_050_000,
      memory: 105_000,
      reads: 10,
      writes: 10,
      fee: 10_500,
    },
  });
  assert.equal(normal.passed, true);
  assert.equal(normal.deltasBps.cpu, "500");

  // Exact boundary (1500 bps = 15% cpu, 1000 bps = 10% mem/reads/writes, 2000 bps = 20% fee)
  const boundary = evaluateResourceVariance({
    entrypoint: "settle",
    simulated: BASE_SIMULATED,
    observed: {
      cpu: 1_150_000,
      memory: 110_000,
      reads: 11,
      writes: 11,
      fee: 12_000,
    },
  });
  assert.equal(boundary.passed, true);
  assert.deepEqual(boundary.breaches, []);
});

test("resource variance flags regressions beyond threshold and rejects missing observed evidence (#340)", () => {
  const regression = evaluateResourceVariance({
    entrypoint: "settle",
    simulated: BASE_SIMULATED,
    observed: {
      cpu: 1_300_000, // +3000 bps > 1500 bps
      memory: 100_000,
      reads: 10,
      writes: 10,
      fee: 15_000, // +5000 bps > 2000 bps
    },
  });
  assert.equal(regression.passed, false);
  assert.deepEqual(
    regression.breaches.map((b) => b.metric),
    ["cpu", "fee"],
  );

  assert.throws(
    () =>
      evaluateResourceVariance({
        entrypoint: "cancel",
        simulated: BASE_SIMULATED,
        observed: null,
      }),
    MissingObservedEvidenceError,
  );

  assert.throws(
    () =>
      evaluateResourceVariance({
        entrypoint: "cancel",
        simulated: BASE_SIMULATED,
        observed: { ...BASE_SIMULATED, cpu: undefined },
      }),
    MissingObservedEvidenceError,
  );
});
