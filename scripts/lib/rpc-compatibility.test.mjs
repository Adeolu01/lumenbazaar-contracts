import assert from "node:assert/strict";
import test from "node:test";
import {
  RpcCompatibilityError,
  SOROBAN_RPC_COMPATIBILITY_MATRIX,
  validateRpcCompatibility,
} from "./rpc-compatibility.mjs";

test("compatibility matrix covers oldest (21.x) and newest (23.x) supported releases and tolerates unknown newer fields (#342)", () => {
  const oldest = SOROBAN_RPC_COMPATIBILITY_MATRIX[0];
  const newest = SOROBAN_RPC_COMPATIBILITY_MATRIX[SOROBAN_RPC_COMPATIBILITY_MATRIX.length - 1];

  const oldestResult = validateRpcCompatibility({
    release: oldest.release,
    supportedMethods: oldest.requiredMethods,
    response: { protocolVersion: 21, status: "healthy" },
  });
  assert.equal(oldestResult.compatible, true);
  assert.deepEqual(oldestResult.missingOptional, ["getVersionInfo"]);

  const newestResult = validateRpcCompatibility({
    release: newest.release,
    supportedMethods: [...newest.requiredMethods, ...newest.optionalMethods],
    response: {
      protocolVersion: 23,
      status: "healthy",
      futureCapabilityFlag: true,
      newerNestedTelemetry: { shard: 1 },
    },
  });
  assert.equal(newestResult.compatible, true);
  assert.deepEqual(newestResult.missingOptional, []);
  assert.ok(newestResult.parsedResponse.unknownFieldsIgnored.includes("futureCapabilityFlag"));
});

test("unsupported required methods block deployment mutations (#342)", () => {
  assert.throws(
    () =>
      validateRpcCompatibility({
        release: "22.x",
        supportedMethods: ["getHealth", "getLatestLedger"],
      }),
    /missing required methods: simulateTransaction/,
  );

  assert.throws(
    () =>
      validateRpcCompatibility({
        release: "19.x",
        supportedMethods: [],
      }),
    RpcCompatibilityError,
  );
});
