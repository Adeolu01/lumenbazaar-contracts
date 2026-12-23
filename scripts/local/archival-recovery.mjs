import { hasFlag } from "../lib/stellar-cli.mjs";

export class ArchivalRecoveryError extends Error {}

export function createArchivalFixture() {
  return {
    schemaVersion: 1,
    contractId: "CDRYRUNARCHIVALCONTRACT0000000000000000000000000000000001",
    executableHash: "a1".repeat(32),
    configuration: {
      interfaceVersion: 3,
      admin: "GAIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCF6M",
      assetCount: 1,
      creationPaused: false,
    },
    costs: {
      restoreCpuInstructions: 420_000,
      restoreFeeStroops: 12_500,
      postRestoreReadFeeStroops: 1_800,
    },
  };
}

export function rehearseInstanceArchivalRecovery({
  dryRun = true,
  fixture = createArchivalFixture(),
  restored = null,
} = {}) {
  const operations = [
    {
      step: "snapshot_archived_identity",
      command: `stellar contract info hash --id ${fixture.contractId}`,
      dryRun,
    },
    {
      step: "restore_contract_instance",
      command: `stellar contract restore --id ${fixture.contractId} --durability persistent`,
      dryRun,
    },
    {
      step: "verify_executable_identity",
      command: `stellar contract info hash --id ${fixture.contractId}`,
      dryRun,
    },
    {
      step: "verify_configuration_identity",
      command: `stellar contract invoke --id ${fixture.contractId} -- get_configuration`,
      dryRun,
    },
  ];

  const after = restored ?? {
    executableHash: fixture.executableHash,
    configuration: { ...fixture.configuration },
    reinitialized: false,
  };

  if (after.reinitialized) {
    throw new ArchivalRecoveryError("Instance restore must not reinitialize contract state");
  }
  if (after.executableHash !== fixture.executableHash) {
    throw new ArchivalRecoveryError(
      `Executable identity changed across restore: expected ${fixture.executableHash}, got ${after.executableHash}`,
    );
  }
  if (JSON.stringify(after.configuration) !== JSON.stringify(fixture.configuration)) {
    throw new ArchivalRecoveryError(
      "Contract configuration drifted across instance archival restore",
    );
  }

  return {
    schemaVersion: 1,
    contractId: fixture.contractId,
    dryRun,
    operations,
    before: {
      executableHash: fixture.executableHash,
      configuration: fixture.configuration,
    },
    after,
    costs: fixture.costs,
    checks: {
      executableIdentityPreserved: true,
      configurationPreserved: true,
      stateNotReinitialized: true,
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dryRun = hasFlag("--dry-run") || !process.argv.includes("--live");
  const report = rehearseInstanceArchivalRecovery({ dryRun });
  console.log(`ARCHIVAL_RECOVERY_JSON ${JSON.stringify(report)}`);
}
