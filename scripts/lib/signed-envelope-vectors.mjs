import { createHash } from "node:crypto";

export const SIGNED_ENVELOPE_SCHEMA_VERSION = 1;
export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const PUBNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";

export const SYNTHETIC_CONTRACT_ID =
  "CDA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4CFV6";
export const SYNTHETIC_ASSET_ID =
  "CCS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LSSM";

// Deterministic synthetic Ed25519 key derivation labels. These keys are
// non-operational, unfunded, and strictly for offline XDR compatibility vectors.
export const SYNTHETIC_SIGNER_LABELS = Object.freeze({
  buyer: "lumenbazaar:signed-envelope-vector:v1:synthetic-buyer",
  seller: "lumenbazaar:signed-envelope-vector:v1:synthetic-seller",
  admin: "lumenbazaar:signed-envelope-vector:v1:synthetic-admin",
  pendingAdmin: "lumenbazaar:signed-envelope-vector:v1:synthetic-pending-admin",
  relayer: "lumenbazaar:signed-envelope-vector:v1:synthetic-relayer",
});

const STELLAR_SECRET_KEY_PATTERN = /\bS[A-Z2-7]{55}\b/;
const FORBIDDEN_SECRET_FIELD_PATTERN =
  /"(?:secretKey|secret_key|privateKey|private_key|mnemonic|seedPhrase|seed_phrase|rawSeed|raw_seed)"\s*:/i;

export function assertSupportedTestnetPassphrase(networkPassphrase) {
  if (networkPassphrase === PUBNET_PASSPHRASE) {
    throw new Error(
      "Mainnet/pubnet passphrases are unsupported for golden signed transaction envelope vectors; use the public testnet passphrase only.",
    );
  }
  if (networkPassphrase !== TESTNET_PASSPHRASE) {
    throw new Error(
      `Unsupported network passphrase ${JSON.stringify(networkPassphrase)}; only public testnet (${JSON.stringify(TESTNET_PASSPHRASE)}) is allowed.`,
    );
  }
}

export function assertNoSecretMaterial(serializedText) {
  if (typeof serializedText !== "string") {
    throw new Error("Expected serialized fixture text as a string.");
  }
  if (STELLAR_SECRET_KEY_PATTERN.test(serializedText)) {
    throw new Error(
      "Forbidden Stellar secret key (S...) detected in signed envelope fixture.",
    );
  }
  if (FORBIDDEN_SECRET_FIELD_PATTERN.test(serializedText)) {
    throw new Error(
      "Forbidden secret/private key or seed field detected in signed envelope fixture.",
    );
  }
}

export function deriveSyntheticKeypair(sdk, role) {
  const label = SYNTHETIC_SIGNER_LABELS[role];
  if (!label) {
    throw new Error(`Unknown synthetic signer role: ${role}`);
  }
  const seed = createHash("sha256").update(label, "utf8").digest();
  return sdk.Keypair.fromRawEd25519Seed(seed);
}

function bytes32(fillByte) {
  return Buffer.alloc(32, fillByte);
}

function buildInvokeContractOperation(sdk, contractId, functionName, args) {
  const contractAddress = sdk.Address.fromString(contractId).toScAddress();
  const hostFunction = sdk.xdr.HostFunction.hostFunctionTypeInvokeContract(
    new sdk.xdr.InvokeContractArgs({
      contractAddress,
      functionName,
      args,
    }),
  );
  return sdk.Operation.invokeHostFunction({
    func: hostFunction,
    auth: [],
  });
}

function buildVectorSpecs(sdk, signers) {
  const buyerAddr = sdk.Address.fromString(signers.buyer.publicKey()).toScVal();
  const sellerAddr = sdk.Address.fromString(signers.seller.publicKey()).toScVal();
  const pendingAdminAddr = sdk.Address.fromString(
    signers.pendingAdmin.publicKey(),
  ).toScVal();
  const assetAddr = sdk.Address.fromString(SYNTHETIC_ASSET_ID).toScVal();

  return [
    {
      id: "create_session_v1",
      operation: "create_session",
      sourceRole: "buyer",
      signerRoles: ["buyer"],
      accountSequenceBeforeTx: "1000000000000",
      fee: "100000",
      timebounds: { minTime: 1700000000, maxTime: 1700000600 },
      args: [
        buyerAddr,
        sellerAddr,
        assetAddr,
        sdk.nativeToScVal(5000000n, { type: "i128" }),
        sdk.xdr.ScVal.scvU32(250000),
        sdk.xdr.ScVal.scvBytes(bytes32(0x11)),
        sdk.xdr.ScVal.scvBytes(bytes32(0x22)),
      ],
    },
    {
      id: "settle_v1",
      operation: "settle",
      sourceRole: "seller",
      signerRoles: ["seller"],
      accountSequenceBeforeTx: "2000000000000",
      fee: "120000",
      timebounds: { minTime: 1700000100, maxTime: 1700000700 },
      args: [
        sdk.xdr.ScVal.scvBytes(bytes32(0x33)),
        sdk.nativeToScVal(1250000n, { type: "i128" }),
        sdk.xdr.ScVal.scvBytes(bytes32(0x44)),
      ],
    },
    {
      id: "cancel_v1",
      operation: "cancel",
      sourceRole: "buyer",
      signerRoles: ["buyer"],
      accountSequenceBeforeTx: "1000000000001",
      fee: "100000",
      timebounds: { minTime: 1700000200, maxTime: 1700000800 },
      args: [sdk.xdr.ScVal.scvBytes(bytes32(0x33))],
    },
    {
      id: "recover_expired_v1",
      operation: "recover_expired",
      sourceRole: "relayer",
      signerRoles: ["relayer"],
      accountSequenceBeforeTx: "3000000000000",
      fee: "100000",
      timebounds: { minTime: 1700000300, maxTime: 1700000900 },
      args: [sdk.xdr.ScVal.scvBytes(bytes32(0x33))],
    },
    {
      id: "propose_admin_v1",
      operation: "propose_admin",
      sourceRole: "admin",
      signerRoles: ["admin"],
      accountSequenceBeforeTx: "4000000000000",
      fee: "150000",
      timebounds: { minTime: 1700000400, maxTime: 1700001000 },
      args: [pendingAdminAddr, sdk.xdr.ScVal.scvU32(300000)],
    },
    {
      id: "extend_session_expiry_cosigned_v1",
      operation: "extend_session_expiry",
      sourceRole: "buyer",
      signerRoles: ["buyer", "seller"],
      accountSequenceBeforeTx: "1000000000002",
      fee: "125000",
      timebounds: { minTime: 1700000500, maxTime: 1700001100 },
      args: [
        sdk.xdr.ScVal.scvBytes(bytes32(0x33)),
        sdk.xdr.ScVal.scvU32(275000),
      ],
    },
  ];
}

export function extractSpecMethods(specText) {
  const normalized = specText.replace(/\r\n/g, "\n");
  const spec = JSON.parse(normalized);
  return new Set(
    spec
      .filter((entry) => entry.function_v0 !== undefined)
      .map((entry) => entry.function_v0.name),
  );
}

export function generateSignedEnvelopeVectors({
  sdk,
  specText,
  stellarSdkVersion = "17.2.1",
  networkPassphrase = TESTNET_PASSPHRASE,
}) {
  assertSupportedTestnetPassphrase(networkPassphrase);
  const normalizedSpec = specText.replace(/\r\n/g, "\n");
  const specMethods = extractSpecMethods(normalizedSpec);
  const sourceSpecSha256 = createHash("sha256")
    .update(normalizedSpec)
    .digest("hex");

  const signers = Object.fromEntries(
    Object.keys(SYNTHETIC_SIGNER_LABELS).map((role) => [
      role,
      deriveSyntheticKeypair(sdk, role),
    ]),
  );

  const specs = buildVectorSpecs(sdk, signers);
  const vectors = specs.map((spec) => {
    if (!specMethods.has(spec.operation)) {
      throw new Error(
        `Envelope vector ${spec.id} references unknown contract method ${spec.operation}.`,
      );
    }
    const sourceKeypair = signers[spec.sourceRole];
    const account = new sdk.Account(
      sourceKeypair.publicKey(),
      spec.accountSequenceBeforeTx,
    );
    const tx = new sdk.TransactionBuilder(account, {
      fee: spec.fee,
      networkPassphrase,
      timebounds: spec.timebounds,
    })
      .addOperation(
        buildInvokeContractOperation(
          sdk,
          SYNTHETIC_CONTRACT_ID,
          spec.operation,
          spec.args,
        ),
      )
      .build();

    tx.sign(...spec.signerRoles.map((role) => signers[role]));

    const envelopeXdr = tx.toXDR();
    const decoded = decodeEnvelopeExpectations({
      envelopeXdr,
      networkPassphrase,
      sdk,
    });

    const signatures = decoded.signatures.map((sig, index) => {
      const role = spec.signerRoles[index];
      return {
        role,
        publicKey: signers[role].publicKey(),
        hintHex: sig.hintHex,
        signatureHex: sig.signatureHex,
        signatureBase64: sig.signatureBase64,
      };
    });

    return {
      id: spec.id,
      operation: spec.operation,
      networkPassphrase,
      envelopeType: decoded.envelopeType,
      envelopeXdr,
      transactionHash: decoded.transactionHash,
      expected: {
        sourceAccount: decoded.sourceAccount,
        sequence: decoded.sequence,
        fee: decoded.fee,
        timebounds: decoded.timebounds,
        memoType: decoded.memoType,
        operationCount: decoded.operationCount,
        hostFunction: decoded.hostFunction,
        signatures,
      },
    };
  });

  const document = {
    schemaVersion: SIGNED_ENVELOPE_SCHEMA_VERSION,
    network: "testnet",
    networkPassphrase,
    contractId: SYNTHETIC_CONTRACT_ID,
    assetId: SYNTHETIC_ASSET_ID,
    sourceSpecSha256,
    stellarSdkVersion,
    securityNotice:
      "Synthetic testnet-only golden fixtures. Public keys are derived offline from public domain labels; no operational or funded secret keys are stored.",
    vectors,
  };

  assertNoSecretMaterial(renderSignedEnvelopeVectors(document));
  return document;
}

export function renderSignedEnvelopeVectors(document) {
  return `${JSON.stringify(document, null, 2)}\n`;
}

export function decodeEnvelopeExpectations({
  envelopeXdr,
  networkPassphrase = TESTNET_PASSPHRASE,
  sdk,
}) {
  assertSupportedTestnetPassphrase(networkPassphrase);
  const envelope = sdk.xdr.TransactionEnvelope.fromXDR(envelopeXdr, "base64");
  const roundtripXdr = envelope.toXDR("base64");
  const envelopeType = envelope.type;

  const tx = sdk.TransactionBuilder.fromXDR(envelopeXdr, networkPassphrase);
  const transactionHash = Buffer.from(tx.hash()).toString("hex");
  const txV1 = envelope.v1.tx;
  const operations = txV1.operations;

  let hostFunction = null;
  if (operations.length > 0) {
    const body = operations[0].body;
    if (body.type === "invokeHostFunction") {
      const invoke = body.invokeHostFunctionOp.hostFunction;
      if (invoke.type === "hostFunctionTypeInvokeContract") {
        const argsStruct = invoke.invokeContract;
        hostFunction = {
          type: "invokeContract",
          contractId: sdk.Address.fromScAddress(
            argsStruct.contractAddress,
          ).toString(),
          functionName: argsStruct.functionName.toString(),
          argCount: argsStruct.args.length,
          argsXdr: argsStruct.args.map((arg) => arg.toXDR("base64")),
        };
      }
    }
  }

  const timebounds = tx.timeBounds
    ? {
        minTime: String(tx.timeBounds.minTime),
        maxTime: String(tx.timeBounds.maxTime),
      }
    : null;

  const signatures = tx.signatures.map((decorated) => {
    const hintBytes = decorated.hint?.value ?? decorated.hint;
    const sigBytes = decorated.signature?.value ?? decorated.signature;
    const hint = Buffer.from(hintBytes);
    const sig = Buffer.from(sigBytes);
    return {
      hintHex: hint.toString("hex"),
      signatureHex: sig.toString("hex"),
      signatureBase64: sig.toString("base64"),
    };
  });

  return {
    envelopeType,
    networkPassphrase,
    sourceAccount: tx.source,
    sequence: String(tx.sequence),
    fee: String(tx.fee),
    timebounds,
    memoType: tx.memo.type,
    operationCount: operations.length,
    hostFunction,
    transactionHash,
    signatures,
    roundtripXdr,
  };
}

export function diffSignedEnvelopeVector(
  expectedVector,
  actualDecoded,
  { actualEnvelopeXdr, actualNetworkPassphrase } = {},
) {
  const diffs = [];
  const pushDiff = (field, expected, actual, reason) => {
    diffs.push({
      vectorId: expectedVector.id,
      operation: expectedVector.operation,
      field,
      expected,
      actual,
      reason,
    });
  };

  const observedPassphrase =
    actualNetworkPassphrase ?? actualDecoded.networkPassphrase;
  if (observedPassphrase !== expectedVector.networkPassphrase) {
    pushDiff(
      "networkPassphrase",
      expectedVector.networkPassphrase,
      observedPassphrase,
      "network passphrase changed",
    );
  }

  if (actualDecoded.envelopeType !== expectedVector.envelopeType) {
    pushDiff(
      "envelopeType",
      expectedVector.envelopeType,
      actualDecoded.envelopeType,
      "transaction envelope XDR union arm changed",
    );
  }

  const exp = expectedVector.expected;
  if (actualDecoded.sourceAccount !== exp.sourceAccount) {
    pushDiff(
      "sourceAccount",
      exp.sourceAccount,
      actualDecoded.sourceAccount,
      "source account changed",
    );
  }
  if (actualDecoded.sequence !== exp.sequence) {
    pushDiff(
      "sequence",
      exp.sequence,
      actualDecoded.sequence,
      "transaction sequence number changed",
    );
  }
  if (actualDecoded.fee !== exp.fee) {
    pushDiff("fee", exp.fee, actualDecoded.fee, "transaction fee changed");
  }

  const expTb = exp.timebounds;
  const actTb = actualDecoded.timebounds;
  if (expTb?.minTime !== actTb?.minTime) {
    pushDiff(
      "timebounds.minTime",
      expTb?.minTime ?? null,
      actTb?.minTime ?? null,
      "timebounds minTime changed",
    );
  }
  if (expTb?.maxTime !== actTb?.maxTime) {
    pushDiff(
      "timebounds.maxTime",
      expTb?.maxTime ?? null,
      actTb?.maxTime ?? null,
      "timebounds maxTime changed",
    );
  }

  if (actualDecoded.memoType !== exp.memoType) {
    pushDiff(
      "memoType",
      exp.memoType,
      actualDecoded.memoType,
      "transaction memo type changed",
    );
  }
  if (actualDecoded.operationCount !== exp.operationCount) {
    pushDiff(
      "operationCount",
      exp.operationCount,
      actualDecoded.operationCount,
      "operation count changed",
    );
  }

  const expHf = exp.hostFunction;
  const actHf = actualDecoded.hostFunction;
  if (expHf?.type !== actHf?.type) {
    pushDiff(
      "hostFunction.type",
      expHf?.type ?? null,
      actHf?.type ?? null,
      "host function type changed",
    );
  }
  if (expHf?.contractId !== actHf?.contractId) {
    pushDiff(
      "hostFunction.contractId",
      expHf?.contractId ?? null,
      actHf?.contractId ?? null,
      "target contract ID changed",
    );
  }
  if (expHf?.functionName !== actHf?.functionName) {
    pushDiff(
      "hostFunction.functionName",
      expHf?.functionName ?? null,
      actHf?.functionName ?? null,
      "invoked contract function name changed",
    );
  }
  if (expHf?.argCount !== actHf?.argCount) {
    pushDiff(
      "hostFunction.argCount",
      expHf?.argCount ?? null,
      actHf?.argCount ?? null,
      "invoked contract argument count changed",
    );
  }
  const maxArgs = Math.max(
    expHf?.argsXdr?.length ?? 0,
    actHf?.argsXdr?.length ?? 0,
  );
  for (let i = 0; i < maxArgs; i += 1) {
    const expArg = expHf?.argsXdr?.[i] ?? null;
    const actArg = actHf?.argsXdr?.[i] ?? null;
    if (expArg !== actArg) {
      pushDiff(
        `hostFunction.argsXdr[${i}]`,
        expArg,
        actArg,
        `encoded ScVal argument ${i} changed`,
      );
    }
  }

  if (actualDecoded.transactionHash !== expectedVector.transactionHash) {
    pushDiff(
      "transactionHash",
      expectedVector.transactionHash,
      actualDecoded.transactionHash,
      "transaction hash digest changed",
    );
  }

  const expSigs = exp.signatures ?? [];
  const actSigs = actualDecoded.signatures ?? [];
  if (expSigs.length !== actSigs.length) {
    pushDiff(
      "signatures.length",
      expSigs.length,
      actSigs.length,
      "signature count changed",
    );
  }
  const minSigs = Math.min(expSigs.length, actSigs.length);
  for (let i = 0; i < minSigs; i += 1) {
    if (actSigs[i].hintHex !== expSigs[i].hintHex) {
      pushDiff(
        `signatures[${i}].hintHex`,
        expSigs[i].hintHex,
        actSigs[i].hintHex,
        `signature ${i} public-key hint changed`,
      );
    }
    if (actSigs[i].signatureBase64 !== expSigs[i].signatureBase64) {
      pushDiff(
        `signatures[${i}].signatureBase64`,
        expSigs[i].signatureBase64,
        actSigs[i].signatureBase64,
        `signature ${i} bytes changed`,
      );
    }
  }

  const observedXdr = actualEnvelopeXdr ?? actualDecoded.roundtripXdr;
  if (observedXdr !== expectedVector.envelopeXdr) {
    pushDiff(
      "envelopeXdr",
      expectedVector.envelopeXdr,
      observedXdr,
      "canonical TransactionEnvelope XDR bytes changed",
    );
  }

  return diffs;
}

export function formatSignedEnvelopeDiff(diffs) {
  return diffs
    .map(
      (diff) =>
        `[${diff.vectorId}/${diff.operation}] ${diff.field}: ${diff.reason} (expected=${JSON.stringify(diff.expected)}, actual=${JSON.stringify(diff.actual)})`,
    )
    .join("\n");
}

export function verifySignedEnvelopeVectors(
  document,
  { sdk, specText, committedText } = {},
) {
  const errors = [];
  const serialized = committedText ?? renderSignedEnvelopeVectors(document);
  try {
    assertNoSecretMaterial(serialized);
  } catch (error) {
    errors.push(error.message);
  }

  if (document?.schemaVersion !== SIGNED_ENVELOPE_SCHEMA_VERSION) {
    errors.push(
      `Unsupported schemaVersion: expected ${SIGNED_ENVELOPE_SCHEMA_VERSION}, received ${document?.schemaVersion}`,
    );
  }

  try {
    assertSupportedTestnetPassphrase(document?.networkPassphrase);
  } catch (error) {
    errors.push(error.message);
  }

  let specMethods = null;
  if (typeof specText === "string") {
    const normalizedSpec = specText.replace(/\r\n/g, "\n");
    const expectedSpecHash = createHash("sha256")
      .update(normalizedSpec)
      .digest("hex");
    if (document?.sourceSpecSha256 !== expectedSpecHash) {
      errors.push(
        `sourceSpecSha256 mismatch: expected ${expectedSpecHash}, received ${document?.sourceSpecSha256}`,
      );
    }
    specMethods = extractSpecMethods(normalizedSpec);
  }

  if (!Array.isArray(document?.vectors) || document.vectors.length === 0) {
    errors.push("Signed envelope fixture must contain a non-empty vectors array.");
    return errors;
  }

  for (const vector of document.vectors) {
    if (specMethods !== null && !specMethods.has(vector.operation)) {
      errors.push(
        `${vector.id}: operation ${vector.operation} is not present in artifacts/spec/upto-session.json`,
      );
    }

    let decoded;
    try {
      decoded = decodeEnvelopeExpectations({
        envelopeXdr: vector.envelopeXdr,
        networkPassphrase: vector.networkPassphrase,
        sdk,
      });
    } catch (error) {
      errors.push(`${vector.id}: failed to decode envelopeXdr: ${error.message}`);
      continue;
    }

    if (decoded.roundtripXdr !== vector.envelopeXdr) {
      errors.push(
        `${vector.id}: XDR round-trip mismatch (re-encoded XDR is not byte-identical)`,
      );
    }

    const diffs = diffSignedEnvelopeVector(vector, decoded);
    for (const diff of diffs) {
      errors.push(formatSignedEnvelopeDiff([diff]));
    }

    const txHashBytes = Buffer.from(decoded.transactionHash, "hex");
    for (let i = 0; i < (vector.expected?.signatures?.length ?? 0); i += 1) {
      const sigExpectation = vector.expected.signatures[i];
      const keypair = sdk.Keypair.fromPublicKey(sigExpectation.publicKey);
      const expectedHintHex = Buffer.from(keypair.signatureHint()).toString("hex");
      if (sigExpectation.hintHex !== expectedHintHex) {
        errors.push(
          `${vector.id}: signatures[${i}] hint ${sigExpectation.hintHex} does not match publicKey ${sigExpectation.publicKey} (${expectedHintHex})`,
        );
      }
      const sigBytes = Buffer.from(sigExpectation.signatureBase64, "base64");
      if (!keypair.verify(txHashBytes, sigBytes)) {
        errors.push(
          `${vector.id}: signatures[${i}] failed Ed25519 verification against ${sigExpectation.publicKey}`,
        );
      }
    }
  }

  return errors;
}
