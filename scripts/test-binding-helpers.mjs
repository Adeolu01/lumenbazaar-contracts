// Tests for the event discriminant, session status and source license helpers.
// Run after `npm --prefix bindings/upto-session run build`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  findLicenseViolations,
  readWorkspaceLicense,
  stampBindingSources,
  withLicenseHeader,
} from "./lib/binding-license.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = join(repoRoot, "bindings", "upto-session");
const bindings = await import("../bindings/upto-session/dist/index.js");
// Resolve the SDK the binding itself uses.
const require = createRequire(join(packageDir, "package.json"));
const { Address, Networks, nativeToScVal, xdr } = await import(
  pathToFileURL(require.resolve("@stellar/stellar-sdk")).href
);

const contractId = "CDI5ZVB4VUQQJ5DJ25M4QBXYI273LN4PHN7TW6BT6VHERELK26SH7YY3";
const otherContractId = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const expected = {
  contractId,
  networkPassphrase: Networks.TESTNET,
  sourceNetworkPassphrase: Networks.TESTNET,
};
const sessionId = new Uint8Array(32).fill(0xab);

const symbol = (value) => xdr.ScVal.scvSymbol(value);
const data = (version) =>
  nativeToScVal({ event_version: version }, { type: { event_version: ["symbol", "u32"] } });

function eventFor(name, overrides = {}) {
  const { topic, indexedField, version } = bindings.CONTRACT_EVENTS[name];
  const indexed =
    indexedField === "session_id" ? nativeToScVal(sessionId) : new Address(contractId).toScVal();
  return {
    type: "contract",
    contractId,
    inSuccessfulContractCall: true,
    topic: [symbol(topic), indexed],
    value: data(version),
    ...overrides,
  };
}

const rejects = (code, event, expectation = expected) =>
  assert.throws(
    () => bindings.decodeContractEvent(event, expectation),
    (error) => error instanceof bindings.EventDecodeError && error.code === code,
    `expected ${code}`,
  );

test("event table matches the frozen spec and the versions the contract emits", () => {
  const spec = JSON.parse(
    readFileSync(join(repoRoot, "artifacts", "interface", "upto-session-v3.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(bindings.CONTRACT_EVENTS).sort(), spec.events.map((e) => e.name).sort());

  const source = readFileSync(join(repoRoot, "contracts", "upto-session", "src", "events.rs"), "utf8");
  for (const event of spec.events) {
    const entry = bindings.CONTRACT_EVENTS[event.name];
    assert.equal(entry.topic, event.prefixTopics[0], event.name);
    assert.equal(entry.indexedField, event.fields.find((f) => f.location === "topic_list").name, event.name);
    const emitted = source.match(new RegExp(`\\n    ${event.name} \\{\\r?\\n[^}]*?event_version: (\\d+)`));
    assert.ok(emitted, `${event.name} publisher not found`);
    assert.equal(entry.version, Number(emitted[1]), event.name);
  }
});

for (const environment of ["node", "browser"]) {
  test(`${environment}: every event decodes from ScVal and base64 XDR`, () => {
    if (environment === "browser") globalThis.window = {};
    try {
      for (const name of Object.keys(bindings.CONTRACT_EVENTS)) {
        const event = eventFor(name);
        const decoded = bindings.decodeContractEvent(event, expected);
        assert.equal(decoded.name, name);
        assert.equal(bindings.contractEventName(decoded.topic), name);
        const wire = {
          ...event,
          topic: event.topic.map((value) => value.toXDR("base64")),
          value: event.value.toXDR("base64"),
        };
        assert.deepEqual(bindings.decodeContractEvent(wire, expected), decoded);
      }
      assert.equal(
        bindings.decodeContractEvent(eventFor("SessionCreated"), expected).indexed.value,
        "ab".repeat(32),
      );
    } finally {
      delete globalThis.window;
    }
  });
}

test("cross-network and foreign-contract events fail closed", () => {
  const event = eventFor("SessionSettled");
  rejects("wrong_network", event, { ...expected, sourceNetworkPassphrase: Networks.STANDALONE });
  rejects("unsupported_network", event, {
    ...expected,
    networkPassphrase: Networks.PUBLIC,
    sourceNetworkPassphrase: Networks.PUBLIC,
  });
  rejects("unsupported_network", event, { contractId });
  rejects("wrong_contract", { ...event, contractId: otherContractId });
  rejects("wrong_contract", { ...event, contractId: undefined });
});

test("malformed, unknown and unsupported events fail closed", () => {
  const event = eventFor("SessionSettled");
  const [prefix, indexed] = event.topic;
  rejects("malformed", { ...event, type: "system" });
  rejects("failed_call", { ...event, inSuccessfulContractCall: false });
  rejects("malformed", { ...event, topic: [prefix] });
  rejects("malformed", { ...event, topic: [prefix, indexed, indexed] });
  rejects("malformed", { ...event, topic: ["not-xdr", indexed] });
  rejects("malformed", { ...event, topic: [nativeToScVal("session_settled"), indexed] });
  rejects("malformed", { ...event, topic: [prefix, nativeToScVal(new Uint8Array(31))] });
  rejects("malformed", { ...eventFor("AssetActivated"), topic: [symbol("asset_activated"), nativeToScVal(sessionId)] });
  rejects("malformed", { ...event, value: symbol("nope") });
  rejects("unknown_event", { ...event, topic: [symbol("session_teleported"), indexed] });
  rejects("unsupported_version", { ...event, value: data(99) });
  assert.equal(bindings.contractEventName("toString"), undefined);
});

test("session status decodes exhaustively and rejects everything else", () => {
  const handlers = Object.fromEntries(bindings.SESSION_STATUSES.map((name) => [name, () => `is ${name}`]));
  assert.equal(bindings.SESSION_STATUSES.length, 5);
  for (const tag of bindings.SESSION_STATUSES) {
    const status = { tag, values: undefined };
    assert.equal(bindings.decodeSessionStatus(status), tag);
    assert.equal(bindings.decodeSessionStatus(JSON.parse(JSON.stringify(status))), tag);
    assert.equal(bindings.matchSessionStatus(status, handlers), `is ${tag}`);
  }
  const cases = [
    ["unknown_status", { tag: "open" }],
    ["unknown_status", { tag: "toString" }],
    ["malformed", null],
    ["malformed", "Open"],
    ["malformed", ["Open"]],
    ["malformed", { tag: 0 }],
    ["malformed", { tag: "Open", values: [1] }],
  ];
  for (const [code, input] of cases) {
    assert.throws(
      () => bindings.matchSessionStatus(input, handlers),
      (error) => error instanceof bindings.SessionStatusDecodeError && error.code === code,
      JSON.stringify(input),
    );
  }
});

test("committed binding sources carry the workspace license", () => {
  const license = readWorkspaceLicense(repoRoot);
  assert.equal(bindings.BINDING_SOURCE_LICENSE, license);
  assert.deepEqual(findLicenseViolations(packageDir, license), []);
  const source = readFileSync(join(packageDir, "src", "index.ts"), "utf8");
  assert.doesNotThrow(() => bindings.assertBindingSourceLicense(source));
  assert.doesNotThrow(() => bindings.assertBindingSourceLicense(source.replaceAll("\n", "\r\n")));
  for (const bad of ["", "export {};", "// SPDX-License-Identifier: GPL-3.0\n", undefined]) {
    assert.equal(bindings.hasBindingSourceLicense(bad), false);
    assert.throws(() => bindings.assertBindingSourceLicense(bad), /SPDX/);
  }
});

test("license check reports missing headers and stamping repairs them idempotently", () => {
  const dir = mkdtempSync(join(tmpdir(), "binding-license-"));
  try {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ license: "GPL-3.0" }));
    writeFileSync(join(dir, "src", "a.ts"), "export {};\n");
    assert.equal(findLicenseViolations(dir, "MIT").length, 2);

    writeFileSync(join(dir, "package.json"), JSON.stringify({ license: "MIT" }));
    stampBindingSources(dir, "MIT");
    stampBindingSources(dir, "MIT");
    assert.deepEqual(findLicenseViolations(dir, "MIT"), []);
    assert.equal(readFileSync(join(dir, "src", "a.ts"), "utf8"), "// SPDX-License-Identifier: MIT\nexport {};\n");
    assert.equal(withLicenseHeader("// SPDX-License-Identifier: X\ncode\n", "MIT"), "// SPDX-License-Identifier: MIT\ncode\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
