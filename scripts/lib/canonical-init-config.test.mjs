import assert from "node:assert/strict";
import test from "node:test";
import {
  CanonicalConfigError,
  digestCanonicalInitConfig,
  serializeCanonicalInitConfig,
} from "./canonical-init-config.mjs";

const ADMIN = "GAIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCF6M";
const ASSET_A = "CCS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LSSM";
const ASSET_B = "CBOFYXC4LROFYXC4LROFYXC4LROFYXC4LROFYXC4LROFYXC4LROFZ7GH";

test("equivalent configurations with reordered keys/assets produce identical bytes and digests (#346)", () => {
  const cfg1 = {
    schemaVersion: 1,
    admin: ADMIN,
    maxSessionDurationLedgers: 518400,
    assetPolicies: [
      { asset: ASSET_A, maxSessionAmount: "1000", assetExposureCeiling: "50000" },
      { asset: ASSET_B, maxSessionAmount: "2000", assetExposureCeiling: "90000" },
    ],
  };

  const cfg2 = {
    assetPolicies: [
      { assetExposureCeiling: 90000n, maxSessionAmount: 2000, asset: ASSET_B },
      { maxSessionAmount: 1000, assetExposureCeiling: "50000", asset: ASSET_A },
    ],
    maxSessionDurationLedgers: 518400,
    admin: ADMIN,
    schemaVersion: 1,
  };

  assert.equal(serializeCanonicalInitConfig(cfg1), serializeCanonicalInitConfig(cfg2));
  assert.equal(digestCanonicalInitConfig(cfg1), digestCanonicalInitConfig(cfg2));

  const modified = { ...cfg1, maxSessionDurationLedgers: 518401 };
  assert.notEqual(digestCanonicalInitConfig(cfg1), digestCanonicalInitConfig(modified));
});

test("rejects duplicate assets and unknown fields (#346)", () => {
  assert.throws(
    () =>
      serializeCanonicalInitConfig({
        schemaVersion: 1,
        admin: ADMIN,
        maxSessionDurationLedgers: 1000,
        assetPolicies: [
          { asset: ASSET_A, maxSessionAmount: "100", assetExposureCeiling: "500" },
          { asset: ASSET_A, maxSessionAmount: "200", assetExposureCeiling: "500" },
        ],
      }),
    CanonicalConfigError,
  );

  assert.throws(
    () =>
      serializeCanonicalInitConfig({
        schemaVersion: 1,
        admin: ADMIN,
        maxSessionDurationLedgers: 1000,
        unexpectedField: true,
        assetPolicies: [{ asset: ASSET_A, maxSessionAmount: "100", assetExposureCeiling: "500" }],
      }),
    CanonicalConfigError,
  );
});
