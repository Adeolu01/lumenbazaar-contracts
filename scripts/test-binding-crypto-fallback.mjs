// Browser crypto fallback test for the generated `upto-session` bindings.
//
// The binding support modules must not depend on `node:crypto`: bundlers and
// browsers do not provide it. This test (1) scans the built output for Node-only
// crypto imports, (2) compares every digest against `node:crypto` known answers
// computed here (this script is Node-only by design), (3) re-runs the digests
// with a simulated browser (`window` defined, `globalThis.crypto` removed), and
// (4) checks the URL-safe base64 path against the `buffer` polyfill the browser
// build uses. All inputs are synthetic.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(repoRoot, "bindings", "upto-session", "dist");
const bindingEntry = pathToFileURL(join(distDir, "index.js")).href;

const NETWORK = "Test SDF Network ; September 2015";
const CONTRACT = "CDI5ZVB4VUQQJ5DJ25M4QBXYI273LN4PHN7TW6BT6VHERELK26SH7YY3";
const entry = {
  address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  invocation: "upto.settle(\u00e9\u4e16\u754c)",
  nonce: "n-1",
  signature: "c2lnbmF0dXJl",
};
const token = {
  networkPassphrase: NETWORK,
  contractId: CONTRACT,
  eventSchemaVersion: 2,
  ledger: 123456,
  transactionHash: "ab".repeat(32),
  eventIndex: 3,
};
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

async function freshBinding(tag) {
  return import(`${bindingEntry}?${tag}`);
}

test("built output has no node:crypto or require('crypto') dependency", () => {
  const offenders = [];
  for (const name of readdirSync(distDir).filter((file) => file.endsWith(".js"))) {
    // Comments may legitimately mention node:crypto; only code can import it.
    const source = readFileSync(join(distDir, name), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    if (/node:crypto|from\s+["']crypto["']|require\(\s*["'](?:node:)?crypto["']\s*\)/.test(source)) {
      offenders.push(name);
    }
  }
  assert.deepEqual(offenders, []);
});

test("digests equal node:crypto known answers", async () => {
  const binding = await freshBinding("node");
  assert.equal(binding.sha256Hex(""), sha256(""));
  assert.equal(binding.sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(binding.sha256Hex("\u00e9\u4e16\u754c\ud83d\ude80"), sha256("\u00e9\u4e16\u754c\ud83d\ude80"));
  assert.equal(binding.authorizationEntryDigest(entry), sha256(binding.serializeAuthorizationEntry(entry)));
  const created = { version: 1, ...token };
  assert.equal(binding.resumeTokenDigest(created), sha256(JSON.stringify(created)));
});

test("digests and tokens are identical in a simulated browser without globalThis.crypto", async () => {
  const nodeBinding = await freshBinding("reference");
  const expectedDigest = nodeBinding.authorizationEntryDigest(entry);
  const expectedToken = nodeBinding.createEventResumeToken(token);

  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  globalThis.window = {};
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
  try {
    const browserBinding = await freshBinding("browser");
    assert.equal(browserBinding.authorizationEntryDigest(entry), expectedDigest);
    assert.equal(browserBinding.createEventResumeToken(token), expectedToken);
    assert.deepEqual(browserBinding.parseEventResumeToken(expectedToken), { version: 1, ...token });
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else delete globalThis.window;
    if (originalCrypto) Object.defineProperty(globalThis, "crypto", originalCrypto);
    else delete globalThis.crypto;
  }
});

test("resume tokens match Node's base64url and the buffer polyfill", async () => {
  const binding = await freshBinding("tokens");
  const encoded = binding.createEventResumeToken(token);
  const json = JSON.stringify({ version: 1, ...token });
  assert.equal(encoded, Buffer.from(json).toString("base64url"));

  // The browser build resolves `buffer` to the npm polyfill; exercise it directly.
  const polyfill = createRequire(join(repoRoot, "bindings", "upto-session", "package.json"))("buffer/").Buffer;
  const viaPolyfill = polyfill
    .from(json, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  assert.equal(viaPolyfill, encoded);
});

test("malformed, unsupported and cross-network resume tokens fail before use", async () => {
  const binding = await freshBinding("failures");
  const good = binding.createEventResumeToken(token);

  for (const bad of [
    "",
    "not base64url!",
    "e30", // {}
    Buffer.from("null").toString("base64url"),
    Buffer.from("[]").toString("base64url"),
    Buffer.from("{").toString("base64url"),
    Buffer.from(JSON.stringify({ version: 2, ...token })).toString("base64url"),
    Buffer.from(JSON.stringify({ version: 1, ...token, eventIndex: -1 })).toString("base64url"),
    Buffer.from(JSON.stringify({ version: 1, ...token, ledger: 1.5 })).toString("base64url"),
    Buffer.from(JSON.stringify({ version: 1, ...token, contractId: "" })).toString("base64url"),
    Buffer.from(JSON.stringify({ version: 1, ...token, networkPassphrase: 7 })).toString("base64url"),
  ]) {
    assert.throws(() => binding.parseEventResumeToken(bad), /^Error: Invalid event resume token$/, bad);
  }
  assert.throws(() => binding.parseEventResumeToken(undefined), /Invalid event resume token/);

  assert.throws(
    () => binding.parseEventResumeToken(good, { networkPassphrase: "Public Global Stellar Network ; September 2015" }),
    /does not match the expected deployment/,
  );
  assert.throws(() => binding.parseEventResumeToken(good, { contractId: "C".padEnd(56, "A") }), /does not match/);
  assert.throws(() => binding.parseEventResumeToken(good, { eventSchemaVersion: 99 }), /does not match/);
  assert.equal(
    binding.parseEventResumeToken(good, { networkPassphrase: NETWORK, contractId: CONTRACT, eventSchemaVersion: 2 }).ledger,
    123456,
  );

  assert.throws(() => binding.createEventResumeToken({ ...token, ledger: -1 }), /Invalid event resume token/);
  assert.throws(() => binding.createEventResumeToken({ ...token, networkPassphrase: "" }), /Invalid event resume token/);
});

test("malformed authorization entries fail before serialization or hashing", async () => {
  const binding = await freshBinding("entries");
  for (const field of Object.keys(entry)) {
    assert.throws(() => binding.authorizationEntryDigest({ ...entry, [field]: "" }), /fields are required/);
    assert.throws(() => binding.authorizationEntryDigest({ ...entry, [field]: undefined }), /fields are required/);
    assert.throws(() => binding.authorizationEntryDigest({ ...entry, [field]: 5 }), /fields are required/);
  }
});

test("rate-limited RPC errors keep a message for callers", async () => {
  const binding = await freshBinding("rpc");
  const classified = binding.classifyRpcError({ status: 429, message: "slow down", retryAfter: 1500 });
  assert.deepEqual(classified, { kind: "rate_limited", retryable: true, retryAfterMs: 1500, message: "slow down" });
  assert.equal(binding.classifyRpcError(undefined).kind, "unknown");
});
