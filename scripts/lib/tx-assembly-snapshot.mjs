import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);

export function loadStellarSdk(repoRoot) {
  return require(join(repoRoot, "bindings", "upto-session", "node_modules", "@stellar", "stellar-sdk"));
}

export function normalizeUnsignedEnvelope(envelopeOrTx, sdk) {
  const tx =
    typeof envelopeOrTx === "string"
      ? sdk.TransactionBuilder.fromXDR(envelopeOrTx, "Test SDF Network ; September 2015")
      : envelopeOrTx;

  const envelope = tx.toEnvelope();
  const txV1 = envelope.v1.tx;
  const operations = tx.operations.map((op) => {
    if (op.type !== "invokeHostFunction") {
      return { type: op.type };
    }
    const invoke = op.func.value;
    return {
      type: op.type,
      contractId: sdk.Address.fromScAddress(invoke.contractAddress).toString(),
      functionName: Buffer.from(invoke.functionName).toString("utf8"),
      argsXdr: invoke.args.map((arg) => arg.toXDR("base64")),
      auth: (op.auth ?? []).map((entry) => entry.toXDR("base64")),
    };
  });

  const ext = txV1.ext;
  let footprint = { readOnly: [], readWrite: [] };
  if (ext?.type === 1 && ext.sorobanData) {
    const resources = ext.sorobanData.resources;
    footprint = {
      readOnly: resources.footprint.readOnly.map((k) => k.toXDR("base64")),
      readWrite: resources.footprint.readWrite.map((k) => k.toXDR("base64")),
    };
  }

  return {
    // Intentional ledger/fee transport metadata separated from semantic structure:
    transport: {
      fee: String(tx.fee),
      sequence: String(tx.sequence),
    },
    semantic: {
      operations,
      footprint,
      timebounds: {
        minTime: String(tx.timeBounds?.minTime ?? "0"),
        maxTime: String(tx.timeBounds?.maxTime ?? "0"),
      },
    },
  };
}

export function diffSemanticSnapshots(expected, actual) {
  const diffs = [];
  if (expected.sdkVersion !== actual.sdkVersion) {
    diffs.push(`sdkVersion: expected ${expected.sdkVersion}, got ${actual.sdkVersion}`);
  }
  if (expected.interfaceVersion !== actual.interfaceVersion) {
    diffs.push(`interfaceVersion: expected ${expected.interfaceVersion}, got ${actual.interfaceVersion}`);
  }
  const expectedMethods = Object.keys(expected.mutations ?? {}).sort();
  const actualMethods = Object.keys(actual.mutations ?? {}).sort();
  if (JSON.stringify(expectedMethods) !== JSON.stringify(actualMethods)) {
    diffs.push(`mutations list changed: expected [${expectedMethods.join(", ")}], got [${actualMethods.join(", ")}]`);
  }
  for (const method of expectedMethods) {
    const exp = expected.mutations?.[method]?.semantic;
    const act = actual.mutations?.[method]?.semantic;
    if (JSON.stringify(exp) !== JSON.stringify(act)) {
      diffs.push(`semantic drift in ${method}:\n  expected: ${JSON.stringify(exp)}\n  actual:   ${JSON.stringify(act)}`);
    }
  }
  return diffs;
}
