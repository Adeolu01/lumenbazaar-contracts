import assert from "node:assert/strict";
import test from "node:test";
import {
  ArchivalRecoveryError,
  createArchivalFixture,
  rehearseInstanceArchivalRecovery,
} from "./archival-recovery.mjs";

test("archival recovery dry-run identifies every operation and preserves identity (#343)", () => {
  const result = rehearseInstanceArchivalRecovery({ dryRun: true });
  assert.equal(result.checks.executableIdentityPreserved, true);
  assert.equal(result.checks.configurationPreserved, true);
  assert.equal(result.checks.stateNotReinitialized, true);
  assert.deepEqual(
    result.operations.map((op) => op.step),
    [
      "snapshot_archived_identity",
      "restore_contract_instance",
      "verify_executable_identity",
      "verify_configuration_identity",
    ],
  );
  assert.ok(result.costs.restoreFeeStroops > 0);
});

test("archival recovery fails if executable hash or configuration changes or state reinitializes (#343)", () => {
  const fixture = createArchivalFixture();

  assert.throws(
    () =>
      rehearseInstanceArchivalRecovery({
        fixture,
        restored: {
          executableHash: "ff".repeat(32),
          configuration: fixture.configuration,
          reinitialized: false,
        },
      }),
    ArchivalRecoveryError,
  );

  assert.throws(
    () =>
      rehearseInstanceArchivalRecovery({
        fixture,
        restored: {
          executableHash: fixture.executableHash,
          configuration: { ...fixture.configuration, admin: "GCHANGEDADMIN" },
          reinitialized: false,
        },
      }),
    ArchivalRecoveryError,
  );

  assert.throws(
    () =>
      rehearseInstanceArchivalRecovery({
        fixture,
        restored: {
          executableHash: fixture.executableHash,
          configuration: fixture.configuration,
          reinitialized: true,
        },
      }),
    ArchivalRecoveryError,
  );
});
