import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PUBNET_PASSPHRASE,
  TESTNET_PASSPHRASE,
  assertNoSecretMaterial,
  assertSupportedTestnetPassphrase,
  decodeEnvelopeExpectations,
  deriveSyntheticKeypair,
  diffSignedEnvelopeVector,
  formatSignedEnvelopeDiff,
  generateSignedEnvelopeVectors,
  renderSignedEnvelopeVectors,
  verifySignedEnvelopeVectors,
} from "./signed-envelope-vectors.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const specText = readFileSync(
  join(repoRoot, "artifacts", "spec", "upto-session.json"),
  "utf8",
).replace(/\r\n/g, "\n");
const packageJson = JSON.parse(
  readFileSync(join(repoRoot, "bindings", "upto-session", "package.json"), "utf8"),
);
const committedPath = join(
  repoRoot,
  "bindings",
  "upto-session",
  "test-vectors",
  "signed-envelopes.v1.json",
);
const committedText = readFileSync(committedPath, "utf8").replace(/\r\n/g, "\n");
const committedDocument = JSON.parse(committedText);
const sdk = await import("../../bindings/upto-session/dist/index.js");

test("regeneration produces byte-identical golden signed transaction envelopes", () => {
  const first = renderSignedEnvelopeVectors(
    generateSignedEnvelopeVectors({
      sdk,
      specText,
      stellarSdkVersion: packageJson.dependencies["@stellar/stellar-sdk"],
    }),
  );
  const second = renderSignedEnvelopeVectors(
    generateSignedEnvelopeVectors({
      sdk,
      specText,
      stellarSdkVersion: packageJson.dependencies["@stellar/stellar-sdk"],
    }),
  );
  assert.equal(first, second);
  assert.equal(committedText, first);
});

test("committed golden signed envelope vectors pass full decode, roundtrip, and Ed25519 verification", () => {
  const errors = verifySignedEnvelopeVectors(committedDocument, {
    sdk,
    specText,
    committedText,
  });
  assert.deepEqual(errors, []);
  assert.ok(committedDocument.vectors.length >= 6);
  const cosigned = committedDocument.vectors.find(
    (vector) => vector.id === "extend_session_expiry_cosigned_v1",
  );
  assert.ok(cosigned);
  assert.equal(cosigned.expected.signatures.length, 2);
});

test("assertNoSecretMaterial rejects Stellar secret keys and private key fields", () => {
  assert.doesNotThrow(() => assertNoSecretMaterial(committedText));
  const syntheticSecret = deriveSyntheticKeypair(sdk, "buyer").secret();
  assert.throws(
    () => assertNoSecretMaterial(`{"leak":"${syntheticSecret}"}`),
    /Forbidden Stellar secret key/,
  );
  assert.throws(
    () => assertNoSecretMaterial(`{"secretKey":"not-allowed"}`),
    /Forbidden secret\/private key/,
  );
  assert.throws(
    () => assertNoSecretMaterial(`{"mnemonic":"word1 word2"}`),
    /Forbidden secret\/private key/,
  );
});

test("unsupported and pubnet network passphrases fail closed", () => {
  assert.doesNotThrow(() => assertSupportedTestnetPassphrase(TESTNET_PASSPHRASE));
  assert.throws(
    () => assertSupportedTestnetPassphrase(PUBNET_PASSPHRASE),
    /Mainnet\/pubnet passphrases are unsupported/,
  );
  assert.throws(
    () => assertSupportedTestnetPassphrase("Custom Private Network ; 2026"),
    /Unsupported network passphrase/,
  );
});

test("changed sequence produces a focused compatibility diff", () => {
  const baseline = committedDocument.vectors[0];
  const buyer = deriveSyntheticKeypair(sdk, "buyer");
  const baseEnvelope = sdk.xdr.TransactionEnvelope.fromXDR(
    baseline.envelopeXdr,
    "base64",
  );
  const mutatedAccount = new sdk.Account(
    baseline.expected.sourceAccount,
    String(BigInt(baseline.expected.sequence) + 4n),
  );
  const mutatedTx = new sdk.TransactionBuilder(mutatedAccount, {
    fee: baseline.expected.fee,
    networkPassphrase: TESTNET_PASSPHRASE,
    timebounds: {
      minTime: Number(baseline.expected.timebounds.minTime),
      maxTime: Number(baseline.expected.timebounds.maxTime),
    },
  })
    .addOperation(baseEnvelope.v1.tx.operations[0])
    .build();
  mutatedTx.sign(buyer);

  const decoded = decodeEnvelopeExpectations({
    envelopeXdr: mutatedTx.toXDR(),
    networkPassphrase: TESTNET_PASSPHRASE,
    sdk,
  });
  const diffs = diffSignedEnvelopeVector(baseline, decoded);
  const fields = diffs.map((diff) => diff.field);
  assert.ok(fields.includes("sequence"));
  assert.ok(fields.includes("transactionHash"));
  assert.ok(fields.includes("signatures[0].signatureBase64"));
  assert.ok(fields.includes("envelopeXdr"));
  assert.ok(!fields.includes("timebounds.minTime"));
  assert.ok(!fields.includes("timebounds.maxTime"));
  assert.ok(!fields.includes("fee"));
  assert.match(formatSignedEnvelopeDiff(diffs), /\[create_session_v1\/create_session\] sequence:/);
});

test("changed timebounds produce a focused compatibility diff", () => {
  const baseline = committedDocument.vectors[1];
  const seller = deriveSyntheticKeypair(sdk, "seller");
  const baseEnvelope = sdk.xdr.TransactionEnvelope.fromXDR(
    baseline.envelopeXdr,
    "base64",
  );
  const mutatedAccount = new sdk.Account(
    baseline.expected.sourceAccount,
    String(BigInt(baseline.expected.sequence) - 1n),
  );
  const mutatedTx = new sdk.TransactionBuilder(mutatedAccount, {
    fee: baseline.expected.fee,
    networkPassphrase: TESTNET_PASSPHRASE,
    timebounds: {
      minTime: Number(baseline.expected.timebounds.minTime),
      maxTime: Number(baseline.expected.timebounds.maxTime) + 60,
    },
  })
    .addOperation(baseEnvelope.v1.tx.operations[0])
    .build();
  mutatedTx.sign(seller);

  const decoded = decodeEnvelopeExpectations({
    envelopeXdr: mutatedTx.toXDR(),
    networkPassphrase: TESTNET_PASSPHRASE,
    sdk,
  });
  const diffs = diffSignedEnvelopeVector(baseline, decoded);
  const fields = diffs.map((diff) => diff.field);
  assert.ok(fields.includes("timebounds.maxTime"));
  assert.ok(!fields.includes("timebounds.minTime"));
  assert.ok(!fields.includes("sequence"));
});

test("changed signature bytes fail verification and produce a focused signature diff", () => {
  const baseline = structuredClone(committedDocument.vectors[2]);
  const corruptedSig = Buffer.from(
    baseline.expected.signatures[0].signatureBase64,
    "base64",
  );
  corruptedSig[0] ^= 0xff;
  baseline.expected.signatures[0].signatureBase64 = corruptedSig.toString("base64");
  baseline.expected.signatures[0].signatureHex = corruptedSig.toString("hex");

  const decoded = decodeEnvelopeExpectations({
    envelopeXdr: baseline.envelopeXdr,
    networkPassphrase: TESTNET_PASSPHRASE,
    sdk,
  });
  const diffs = diffSignedEnvelopeVector(baseline, decoded);
  assert.deepEqual(
    diffs.map((diff) => diff.field),
    ["signatures[0].signatureBase64"],
  );

  const mutatedDoc = structuredClone(committedDocument);
  mutatedDoc.vectors[2] = baseline;
  const errors = verifySignedEnvelopeVectors(mutatedDoc, { sdk, specText });
  assert.ok(errors.some((error) => error.includes("signatures[0].signatureBase64")));
  assert.ok(errors.some((error) => error.includes("failed Ed25519 verification")));
});

test("changed network passphrase produces a focused passphrase diff", () => {
  const baseline = committedDocument.vectors[0];
  const decoded = decodeEnvelopeExpectations({
    envelopeXdr: baseline.envelopeXdr,
    networkPassphrase: TESTNET_PASSPHRASE,
    sdk,
  });
  const diffs = diffSignedEnvelopeVector(baseline, decoded, {
    actualNetworkPassphrase: "Test SDF Future Network ; October 2022",
  });
  assert.deepEqual(
    diffs.map((diff) => diff.field),
    ["networkPassphrase"],
  );
});
