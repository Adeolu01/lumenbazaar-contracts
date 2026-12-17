// Unit tests for transaction fee ceiling preflight checks in the TypeScript
// binding (scripts/templates/amounts.ts and scripts/templates/transactionEvidence.ts).
// Offline: synthetic transactions, RPC, signer, and clock are injected.
// Run after building the binding:
//   npm --prefix bindings/upto-session run build
//   node --test scripts/test-fee-ceiling.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fakeClient,
  fakeTime,
  mockRpc,
  recordingSigner,
  successPoll,
  syntheticTransaction,
} from "./lib/transaction-evidence-fixtures.mjs";

const sdk = await import("../bindings/upto-session/dist/index.js");
const {
  DEFAULT_NETWORK_FEE_CEILINGS,
  EvidenceError,
  Networks,
  cancelWithEvidence,
  createSessionWithEvidence,
  evaluateTransactionFeeCeiling,
  extendTtlWithEvidence,
  extractTransactionFees,
  parseStroops,
  preflightTransactionFee,
  resolveFeeCeiling,
  settleWithEvidence,
  xdr,
} = sdk;

const TESTNET = Networks.TESTNET;
const STANDALONE = Networks.STANDALONE;
const sessionIdBytes = Buffer.alloc(32, 0x5e);

// Fixtures covering normal, exact-limit, and excessive fees.
const FEE_FIXTURES = {
  normal: {
    totalFeeStroops: "250100",
    minResourceFee: "250000",
    expectedClassic: 100n,
    expectedResource: 250_000n,
    expectedTotal: 250_100n,
  },
  exactDefaultLimit: {
    totalFeeStroops: "10000000",
    minResourceFee: "9900000",
    expectedClassic: 100_000n,
    expectedResource: 9_900_000n,
    expectedTotal: 10_000_000n,
  },
  excessiveTotalByOne: {
    totalFeeStroops: "10000001",
    minResourceFee: "9900001",
    expectedClassic: 100_000n,
    expectedResource: 9_900_001n,
    expectedTotal: 10_000_001n,
  },
  excessiveClassicByOne: {
    totalFeeStroops: "200101",
    minResourceFee: "100100",
    expectedClassic: 100_001n,
    expectedResource: 100_100n,
    expectedTotal: 200_101n,
  },
  excessiveResourceByOne: {
    totalFeeStroops: "9900101",
    minResourceFee: "9900001",
    expectedClassic: 100n,
    expectedResource: 9_900_001n,
    expectedTotal: 9_900_101n,
  },
};

function assembledWithFees(networkPassphrase, totalFeeStroops, minResourceFee) {
  return {
    built: syntheticTransaction(sdk, networkPassphrase, "100", totalFeeStroops),
    simulation: minResourceFee !== undefined ? { minResourceFee } : undefined,
  };
}

test("parseStroops uses exact integer arithmetic and rejects floats, negatives, and unsafe numbers", () => {
  assert.equal(parseStroops(0), 0n);
  assert.equal(parseStroops(0n), 0n);
  assert.equal(parseStroops("0"), 0n);
  assert.equal(parseStroops(Number.MAX_SAFE_INTEGER), 9_007_199_254_740_991n);
  assert.equal(parseStroops("9007199254740993"), 9_007_199_254_740_993n);
  assert.equal(parseStroops(9_007_199_254_740_993n), 9_007_199_254_740_993n);

  for (const invalid of [
    -1,
    -1n,
    1.5,
    0.1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    "",
    " 100",
    "100 ",
    "-100",
    "+100",
    "100.5",
    "1e5",
    "abc",
    null,
    undefined,
  ]) {
    assert.throws(() => parseStroops(invalid), RangeError);
  }
});

test("normal fee fixture is approved and reports classic and resource components separately", () => {
  const f = FEE_FIXTURES.normal;
  const result = preflightTransactionFee(
    assembledWithFees(TESTNET, f.totalFeeStroops, f.minResourceFee),
    { networkPassphrase: TESTNET },
  );
  assert.equal(result.allowed, true);
  assert.equal(result.status, "within_ceiling");
  assert.equal(result.network, "testnet");
  assert.deepEqual(result.fees, {
    totalFeeStroops: f.expectedTotal,
    classicFeeStroops: f.expectedClassic,
    resourceFeeStroops: f.expectedResource,
  });
  assert.equal(
    result.headroomStroops,
    DEFAULT_NETWORK_FEE_CEILINGS.testnet.maxTotalFeeStroops - f.expectedTotal,
  );
});

test("exact-limit fee fixture is approved with zero headroom", () => {
  const f = FEE_FIXTURES.exactDefaultLimit;
  const result = preflightTransactionFee(
    assembledWithFees(TESTNET, f.totalFeeStroops, f.minResourceFee),
    { networkPassphrase: TESTNET },
  );
  assert.equal(result.allowed, true);
  assert.equal(result.status, "within_ceiling");
  assert.deepEqual(result.fees, {
    totalFeeStroops: f.expectedTotal,
    classicFeeStroops: f.expectedClassic,
    resourceFeeStroops: f.expectedResource,
  });
  assert.equal(result.headroomStroops, 0n);
});

test("excessive fee fixtures fail preflight with exact per-component violations", () => {
  const totalExcess = preflightTransactionFee(
    assembledWithFees(
      TESTNET,
      FEE_FIXTURES.excessiveTotalByOne.totalFeeStroops,
      FEE_FIXTURES.excessiveTotalByOne.minResourceFee,
    ),
    { networkPassphrase: TESTNET },
  );
  assert.equal(totalExcess.allowed, false);
  assert.equal(totalExcess.status, "exceeds_ceiling");
  assert.deepEqual(totalExcess.fees, {
    totalFeeStroops: 10_000_001n,
    classicFeeStroops: 100_000n,
    resourceFeeStroops: 9_900_001n,
  });
  assert.deepEqual(totalExcess.violations, [
    {
      component: "total",
      actualStroops: 10_000_001n,
      ceilingStroops: 10_000_000n,
      excessStroops: 1n,
    },
    {
      component: "resource",
      actualStroops: 9_900_001n,
      ceilingStroops: 9_900_000n,
      excessStroops: 1n,
    },
  ]);

  const classicExcess = preflightTransactionFee(
    assembledWithFees(
      STANDALONE,
      FEE_FIXTURES.excessiveClassicByOne.totalFeeStroops,
      FEE_FIXTURES.excessiveClassicByOne.minResourceFee,
    ),
    { networkPassphrase: STANDALONE },
  );
  assert.equal(classicExcess.allowed, false);
  assert.equal(classicExcess.network, "standalone");
  assert.deepEqual(classicExcess.violations, [
    {
      component: "classic",
      actualStroops: 100_001n,
      ceilingStroops: 100_000n,
      excessStroops: 1n,
    },
  ]);

  const resourceExcess = preflightTransactionFee(
    assembledWithFees(
      TESTNET,
      FEE_FIXTURES.excessiveResourceByOne.totalFeeStroops,
      FEE_FIXTURES.excessiveResourceByOne.minResourceFee,
    ),
    { networkPassphrase: TESTNET },
  );
  assert.equal(resourceExcess.allowed, false);
  assert.deepEqual(resourceExcess.violations, [
    {
      component: "resource",
      actualStroops: 9_900_001n,
      ceilingStroops: 9_900_000n,
      excessStroops: 1n,
    },
  ]);
});

test("boundary values above Number.MAX_SAFE_INTEGER compare with exact integer precision without rounding", () => {
  // In IEEE-754 double precision, 9007199254740992 === 9007199254740993.
  // BigInt arithmetic must distinguish them by exactly 1 stroop.
  const limit = 9_007_199_254_740_992n;
  const overByOne = 9_007_199_254_740_993n;

  const exact = evaluateTransactionFeeCeiling(
    {
      totalFeeStroops: limit,
      classicFeeStroops: 100n,
      resourceFeeStroops: limit - 100n,
    },
    {
      networkPassphrase: TESTNET,
      feeCeiling: {
        maxTotalFeeStroops: limit,
        maxResourceFeeStroops: limit - 100n,
        maxClassicFeeStroops: 100n,
      },
    },
  );
  assert.equal(exact.allowed, true);
  assert.equal(exact.headroomStroops, 0n);

  const exceeded = evaluateTransactionFeeCeiling(
    {
      totalFeeStroops: overByOne,
      classicFeeStroops: 100n,
      resourceFeeStroops: overByOne - 100n,
    },
    {
      networkPassphrase: TESTNET,
      feeCeiling: {
        maxTotalFeeStroops: limit,
        maxResourceFeeStroops: limit - 100n,
        maxClassicFeeStroops: 100n,
      },
    },
  );
  assert.equal(exceeded.allowed, false);
  assert.equal(exceeded.violations.length, 2);
  assert.equal(exceeded.violations[0].component, "total");
  assert.equal(exceeded.violations[0].excessStroops, 1n);
  assert.equal(exceeded.violations[1].component, "resource");
  assert.equal(exceeded.violations[1].excessStroops, 1n);
});

test("caller-supplied ceilings override network defaults and unsupported networks fail closed", () => {
  const tighter = resolveFeeCeiling(TESTNET, { maxTotalFeeStroops: 500_000n });
  assert.equal(tighter.maxTotalFeeStroops, 500_000n);
  assert.equal(tighter.maxResourceFeeStroops, undefined);
  assert.equal(tighter.maxClassicFeeStroops, undefined);

  const higher = preflightTransactionFee(
    assembledWithFees(TESTNET, "15000100", "15000000"),
    { networkPassphrase: TESTNET, feeCeiling: { maxTotalFeeStroops: 20_000_000n } },
  );
  assert.equal(higher.allowed, true);
  assert.equal(higher.headroomStroops, 4_999_900n);

  for (const unsupported of [Networks.PUBLIC, Networks.FUTURENET, "Unknown Network", ""]) {
    assert.throws(() => resolveFeeCeiling(unsupported), RangeError);
  }
});

test("extractTransactionFees rejects inconsistent simulated fees where resource fee exceeds total fee", () => {
  assert.throws(
    () =>
      extractTransactionFees({
        totalFeeStroops: 100n,
        resourceFeeStroops: 101n,
      }),
    /exceeds total transaction fee/,
  );
  assert.throws(() => extractTransactionFees({}), /missing a total transaction fee/);
});

test("write helpers never invoke signer or RPC when transaction exceeds configured fee ceiling", async () => {
  const flows = [
    ["create_session", createSessionWithEvidence, { buyer: "G", seller: "G", asset: "C", max_amount: 1n, expires_at_ledger: 2, resource_hash: Buffer.alloc(32, 9) }],
    ["settle", settleWithEvidence, { session_id: sessionIdBytes, actual_amount: 1n, usage_hash: Buffer.alloc(32, 14) }],
    ["cancel", cancelWithEvidence, { session_id: sessionIdBytes }],
    ["extend_ttl", extendTtlWithEvidence, { session_id: sessionIdBytes }],
  ];

  for (const [method, flow, args] of flows) {
    const client = fakeClient(sdk, TESTNET, {
      built: syntheticTransaction(sdk, TESTNET, "100", "500101"),
      simulation: { minResourceFee: "500000" },
    });
    const signer = recordingSigner();
    const rpc = mockRpc({ polls: [successPoll(sdk)] });

    await assert.rejects(
      flow(client, args, {
        networkPassphrase: TESTNET,
        rpc,
        signer,
        feeCeiling: { maxTotalFeeStroops: 500_100n },
        ...fakeTime(),
      }),
      (error) => {
        assert.ok(error instanceof EvidenceError);
        assert.equal(error.code, "fee_ceiling_exceeded");
        assert.match(error.message, new RegExp(method));
        assert.equal(error.feePreflight?.allowed, false);
        assert.equal(error.feePreflight?.status, "exceeds_ceiling");
        assert.deepEqual(error.feePreflight?.fees, {
          totalFeeStroops: 500_101n,
          classicFeeStroops: 101n,
          resourceFeeStroops: 500_000n,
        });
        assert.equal(error.feePreflight?.violations[0].excessStroops, 1n);
        return true;
      },
    );

    assert.equal(signer.calls.length, 0, `${method} must never invoke signer above ceiling`);
    assert.equal(rpc.state.sent.length, 0, `${method} must never submit to RPC above ceiling`);
  }
});

test("write helpers sign and confirm transactions at the exact configured fee ceiling", async () => {
  const client = fakeClient(sdk, TESTNET, {
    built: syntheticTransaction(sdk, TESTNET, "100", "500100"),
    simulation: { minResourceFee: "500000" },
  });
  const signer = recordingSigner();
  const rpc = mockRpc({ polls: [successPoll(sdk, xdr.ScVal.scvVoid())] });

  const evidence = await cancelWithEvidence(
    client,
    { session_id: sessionIdBytes },
    {
      networkPassphrase: TESTNET,
      rpc,
      signer,
      feeCeiling: {
        maxTotalFeeStroops: 500_100n,
        maxResourceFeeStroops: 500_000n,
        maxClassicFeeStroops: 100n,
      },
      ...fakeTime(),
    },
  );

  assert.equal(evidence.status, "confirmed");
  assert.equal(signer.calls.length, 1);
  assert.equal(rpc.state.sent.length, 1);
});

test("write helpers reject invalid feeCeiling configuration before calling client or signer", async () => {
  const client = fakeClient(sdk, TESTNET);
  const signer = recordingSigner();
  const rpc = mockRpc({ polls: [successPoll(sdk)] });

  await assert.rejects(
    cancelWithEvidence(
      client,
      { session_id: sessionIdBytes },
      {
        networkPassphrase: TESTNET,
        rpc,
        signer,
        feeCeiling: { maxTotalFeeStroops: 100.5 },
        ...fakeTime(),
      },
    ),
    (error) => {
      assert.ok(error instanceof EvidenceError);
      assert.equal(error.code, "invalid_configuration");
      return true;
    },
  );
  assert.equal(client.calls.length, 0);
  assert.equal(signer.calls.length, 0);
});
