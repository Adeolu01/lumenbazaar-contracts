import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  addressFromScVal,
  addressFromXdrBase64,
  addressToScVal,
  addressToXdrBase64,
  canonicalizeStellarAddress,
} from "../bindings/upto-session/dist/addressCanonicalization.js";

const repoRoot = join(fileURLToPath(import.meta.url), "..", "..");
const vectors = JSON.parse(
  readFileSync(join(repoRoot, "bindings", "upto-session", "test-vectors", "address-vectors.json"), "utf8"),
);

for (const env of ["node", "browser"]) {
  if (env === "browser") {
    globalThis.window = {};
  }
  try {
    for (const valid of vectors.valid) {
      const canonical = canonicalizeStellarAddress(valid.address, { expectedKind: valid.kind });
      assert.equal(canonical, valid.address);

      // Network-bound check succeeds with valid passphrase and fails on blank passphrase
      assert.equal(
        canonicalizeStellarAddress(valid.address, {
          expectedKind: valid.kind,
          networkPassphrase: "Test SDF Network ; September 2015",
        }),
        valid.address,
      );
      assert.throws(
        () => canonicalizeStellarAddress(valid.address, { networkPassphrase: "   " }),
        /networkPassphrase/,
      );

      // Byte-for-byte ScVal + XDR round-trip
      const scVal = addressToScVal(valid.address, { expectedKind: valid.kind });
      assert.equal(addressFromScVal(scVal, { expectedKind: valid.kind }), valid.address);

      const xdrB64 = addressToXdrBase64(valid.address, { expectedKind: valid.kind });
      assert.equal(xdrB64, valid.scValXdrBase64);
      assert.equal(addressFromXdrBase64(xdrB64, { expectedKind: valid.kind }), valid.address);
    }

    for (const invalid of vectors.invalid) {
      assert.throws(
        () => canonicalizeStellarAddress(invalid.input, invalid.expectedKind ? { expectedKind: invalid.expectedKind } : {}),
        `Expected rejection for ${invalid.reason}`,
      );
    }
  } finally {
    delete globalThis.window;
  }
}

console.log(
  `verified ${vectors.valid.length} valid and ${vectors.invalid.length} invalid address canonicalization vectors (Node + browser-compatible)`,
);
