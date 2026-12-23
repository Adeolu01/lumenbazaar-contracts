import assert from "node:assert/strict";
import {
  assertSupportedContractVersion,
  negotiateContractVersion,
  preflightContractVersion,
  SUPPORTED_INTERFACE_RANGE,
  UnsupportedContractVersionError,
} from "../bindings/upto-session/dist/versionNegotiation.js";

const CONTRACT_ID = "CDI5ZVB4VUQQJ5DJ25M4QBXYI273LN4PHN7TW6BT6VHERELK26SH7YY3";
const TESTNET = "Test SDF Network ; September 2015";

const supported = negotiateContractVersion({
  deployedVersion: 3,
  contractId: CONTRACT_ID,
  networkPassphrase: TESTNET,
});
assert.equal(supported.status, "supported");
assert.equal(supported.deployedVersion, 3);
assert.equal(supported.contractId, CONTRACT_ID);
assert.equal(supported.networkPassphrase, TESTNET);
assert.deepEqual(supported.supportedRange, SUPPORTED_INTERFACE_RANGE);
assert.doesNotThrow(() =>
  assertSupportedContractVersion({ deployedVersion: 3, contractId: CONTRACT_ID, networkPassphrase: TESTNET }),
);

const older = negotiateContractVersion({
  deployedVersion: 2,
  contractId: CONTRACT_ID,
  networkPassphrase: TESTNET,
});
assert.equal(older.status, "unsupported-older");
assert.throws(
  () => assertSupportedContractVersion({ deployedVersion: 2, contractId: CONTRACT_ID, networkPassphrase: TESTNET }),
  UnsupportedContractVersionError,
);

const newer = negotiateContractVersion({
  deployedVersion: 4,
  contractId: CONTRACT_ID,
  networkPassphrase: TESTNET,
});
assert.equal(newer.status, "unsupported-newer");
assert.throws(
  () => assertSupportedContractVersion({ deployedVersion: 4, contractId: CONTRACT_ID, networkPassphrase: TESTNET }),
  /unsupported-newer/,
);

for (const badVersion of [null, undefined, 0, -1, 3.5, "3"]) {
  const unknown = negotiateContractVersion({
    deployedVersion: badVersion,
    contractId: CONTRACT_ID,
    networkPassphrase: TESTNET,
  });
  assert.equal(unknown.status, "unknown");
}

assert.throws(
  () => negotiateContractVersion({ deployedVersion: 3, contractId: "BAD", networkPassphrase: TESTNET }),
  /Invalid contractId/,
);
assert.throws(
  () => negotiateContractVersion({ deployedVersion: 3, contractId: CONTRACT_ID, networkPassphrase: "" }),
  /networkPassphrase/,
);

const queriedTargets = [];
const preflightOk = await preflightContractVersion({
  contractId: CONTRACT_ID,
  networkPassphrase: TESTNET,
  queryVersion: async (target) => {
    queriedTargets.push(target);
    return 3;
  },
});
assert.equal(preflightOk.status, "supported");
assert.deepEqual(queriedTargets, [{ contractId: CONTRACT_ID, networkPassphrase: TESTNET }]);

const preflightErr = await preflightContractVersion({
  contractId: CONTRACT_ID,
  networkPassphrase: TESTNET,
  queryVersion: async () => {
    throw new Error("RPC unavailable");
  },
});
assert.equal(preflightErr.status, "unknown");

console.log("version negotiation matrix verified");
