import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const fixtureFile = JSON.parse(
  readFileSync(join(dir, "..", "..", "test-vectors", "fee-bump-compatibility.v1.json"), "utf8"),
);

function evaluateFeeBumpEnvelope(fixture, expectedNetworkPassphrase, supportedWallets) {
  if (!supportedWallets.has(fixture.walletPath)) {
    return "rejected_unsupported_wallet_path";
  }
  if (fixture.networkPassphrase !== expectedNetworkPassphrase) {
    return "rejected_wrong_network";
  }
  if (fixture.currentLedger > fixture.inner.maxLedger) {
    return "rejected_expired";
  }
  if (fixture.outer.maxFeeStroops < fixture.inner.feeStroops) {
    return "rejected_insufficient_outer_fee";
  }
  const innerDigest = createHash("sha256").update(fixture.inner.txBytesHex, "hex").digest("hex");
  const wrappedDigest = createHash("sha256")
    .update(fixture.outer.wrappedInnerTxBytesHex, "hex")
    .digest("hex");
  assert.equal(wrappedDigest, innerDigest, "Inner transaction bytes must remain unchanged");
  return "accepted";
}

test("fee-bump compatibility fixtures verify inner byte preservation and fail-closed rejections (#341)", () => {
  const supportedWallets = new Set(fixtureFile.supportedWalletPaths);

  for (const fixture of fixtureFile.fixtures) {
    assert.ok(fixture.inner.sourceAccount.startsWith("G"));
    assert.ok(fixture.outer.feeSource.startsWith("G"));
    const outcome = evaluateFeeBumpEnvelope(
      fixture,
      fixtureFile.expectedNetworkPassphrase,
      supportedWallets,
    );
    assert.equal(outcome, fixture.expectedOutcome, `Mismatch on fixture ${fixture.id}`);
  }
});
