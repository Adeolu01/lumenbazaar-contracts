import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadStellarSdk, normalizeUnsignedEnvelope } from "./lib/tx-assembly-snapshot.mjs";

const repoRoot = join(fileURLToPath(import.meta.url), "..", "..");
const sdk = loadStellarSdk(repoRoot);

const pkg = JSON.parse(readFileSync(join(repoRoot, "bindings", "upto-session", "package.json"), "utf8"));
const interfaceFixture = JSON.parse(
  readFileSync(join(repoRoot, "artifacts", "interface", "upto-session-v3.json"), "utf8"),
);

const SYNTHETIC_ACCOUNT = sdk.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 0x11));
const SYNTHETIC_SELLER = sdk.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 0x22));
const SYNTHETIC_CONTRACT = sdk.StrKey.encodeContract(Buffer.alloc(32, 0x33));
const SYNTHETIC_ASSET = sdk.StrKey.encodeContract(Buffer.alloc(32, 0x44));
const SYNTHETIC_HASH = Buffer.alloc(32, 0xaa);
const NETWORK = "Test SDF Network ; September 2015";

const MUTATING_METHODS = [
  "initialize",
  "create_session",
  "settle",
  "cancel",
  "reject",
  "recover_expired",
  "recover_expired_batch",
  "extend_ttl",
  "extend_session_expiry",
  "reduce_session_cap",
  "pause_creation",
  "resume_creation",
  "activate_asset",
  "deprecate_asset",
  "remove_asset",
  "propose_admin",
  "accept_admin",
  "cancel_admin_rotation",
  "recover_surplus",
  "propose_asset_cap_increase",
  "accept_asset_cap_increase",
  "cancel_asset_cap_increase",
  "set_asset_exposure_ceiling",
  "set_buyer_exposure_ceiling",
  "set_seller_exposure_ceiling",
  "set_asset_max_session_amount",
  "set_asset_min_session_amount",
  "set_max_buyer_open_sessions",
  "set_max_seller_open_sessions",
];

function sampleArgsFor(method) {
  switch (method) {
    case "initialize":
      return [
        sdk.Address.fromString(SYNTHETIC_ACCOUNT).toScVal(),
        sdk.xdr.ScVal.scvVec([
          sdk.xdr.ScVal.scvMap([
            new sdk.xdr.ScMapEntry({
              key: sdk.xdr.ScVal.scvSymbol("asset"),
              val: sdk.Address.fromString(SYNTHETIC_ASSET).toScVal(),
            }),
            new sdk.xdr.ScMapEntry({
              key: sdk.xdr.ScVal.scvSymbol("max_session_amount"),
              val: sdk.nativeToScVal(1_000_000n, { type: "i128" }),
            }),
          ]),
        ]),
      ];
    case "create_session":
      return [
        sdk.Address.fromString(SYNTHETIC_ACCOUNT).toScVal(),
        sdk.Address.fromString(SYNTHETIC_SELLER).toScVal(),
        sdk.Address.fromString(SYNTHETIC_ASSET).toScVal(),
        sdk.nativeToScVal(1_000_000n, { type: "i128" }),
        sdk.xdr.ScVal.scvU32(500_000),
        sdk.xdr.ScVal.scvBytes(SYNTHETIC_HASH),
      ];
    case "settle":
      return [
        sdk.xdr.ScVal.scvBytes(SYNTHETIC_HASH),
        sdk.nativeToScVal(500_000n, { type: "i128" }),
        sdk.xdr.ScVal.scvBytes(SYNTHETIC_HASH),
      ];
    case "cancel":
    case "reject":
    case "recover_expired":
    case "extend_ttl":
      return [sdk.xdr.ScVal.scvBytes(SYNTHETIC_HASH)];
    case "recover_expired_batch":
      return [sdk.xdr.ScVal.scvVec([sdk.xdr.ScVal.scvBytes(SYNTHETIC_HASH)])];
    case "extend_session_expiry":
      return [sdk.xdr.ScVal.scvBytes(SYNTHETIC_HASH), sdk.xdr.ScVal.scvU32(600_000)];
    case "reduce_session_cap":
      return [sdk.xdr.ScVal.scvBytes(SYNTHETIC_HASH), sdk.nativeToScVal(500_000n, { type: "i128" })];
    case "pause_creation":
    case "resume_creation":
    case "accept_admin":
    case "cancel_admin_rotation":
      return [];
    case "activate_asset":
    case "deprecate_asset":
    case "remove_asset":
    case "accept_asset_cap_increase":
    case "cancel_asset_cap_increase":
      return [sdk.Address.fromString(SYNTHETIC_ASSET).toScVal()];
    case "propose_admin":
      return [sdk.Address.fromString(SYNTHETIC_SELLER).toScVal(), sdk.xdr.ScVal.scvU32(500_000)];
    case "recover_surplus":
      return [
        sdk.Address.fromString(SYNTHETIC_ASSET).toScVal(),
        sdk.Address.fromString(SYNTHETIC_ACCOUNT).toScVal(),
      ];
    case "propose_asset_cap_increase":
    case "set_asset_exposure_ceiling":
    case "set_buyer_exposure_ceiling":
    case "set_seller_exposure_ceiling":
    case "set_asset_max_session_amount":
    case "set_asset_min_session_amount":
      return [
        sdk.Address.fromString(SYNTHETIC_ASSET).toScVal(),
        sdk.nativeToScVal(2_000_000n, { type: "i128" }),
      ];
    case "set_max_buyer_open_sessions":
    case "set_max_seller_open_sessions":
      return [sdk.xdr.ScVal.scvU32(10)];
    default:
      throw new Error(`No snapshot fixture args defined for ${method}`);
  }
}

export function buildAllMutationSnapshots() {
  const contract = new sdk.Contract(SYNTHETIC_CONTRACT);
  const footprintKey = sdk.xdr.LedgerKey.contractData(
    new sdk.xdr.LedgerKeyContractData({
      contract: sdk.Address.fromString(SYNTHETIC_CONTRACT).toScAddress(),
      key: sdk.xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: sdk.xdr.ContractDataDurability.persistent,
    }),
  );
  const sorobanData = new sdk.SorobanDataBuilder()
    .setReadOnly([footprintKey])
    .setReadWrite([])
    .build();

  const mutations = {};
  for (const method of [...MUTATING_METHODS].sort()) {
    const account = new sdk.Account(SYNTHETIC_ACCOUNT, "100");
    const tx = new sdk.TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: NETWORK,
      timebounds: { minTime: 0, maxTime: 1_700_000_000 },
    })
      .addOperation(contract.call(method, ...sampleArgsFor(method)))
      .setSorobanData(sorobanData)
      .build();

    mutations[method] = normalizeUnsignedEnvelope(tx, sdk);
  }

  return {
    schemaVersion: 1,
    sdkVersion: pkg.dependencies["@stellar/stellar-sdk"],
    interfaceVersion: interfaceFixture.interfaceVersion,
    syntheticOnly: true,
    mutations,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const snapshot = buildAllMutationSnapshots();
  const outPath = join(repoRoot, "bindings", "upto-session", "test-vectors", "tx-assembly-snapshots.json");
  writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  console.log(`wrote ${Object.keys(snapshot.mutations).length} mutation tx snapshots to ${outPath}`);
}
