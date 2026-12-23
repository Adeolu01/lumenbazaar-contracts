// SPDX-License-Identifier: MIT OR Apache-2.0
import { StrKey } from "@stellar/stellar-sdk";

export interface InterfaceVersionRange {
  readonly min: number;
  readonly max: number;
  readonly preferred: number;
}

export const SUPPORTED_INTERFACE_RANGE: InterfaceVersionRange = Object.freeze({
  min: 3,
  max: 3,
  preferred: 3,
});

export type VersionNegotiationStatus =
  | "supported"
  | "unsupported-older"
  | "unsupported-newer"
  | "unknown";

export interface VersionNegotiationResult {
  readonly status: VersionNegotiationStatus;
  readonly deployedVersion: number | null;
  readonly contractId: string;
  readonly networkPassphrase: string;
  readonly supportedRange: InterfaceVersionRange;
  readonly reason: string | null;
}

export class UnsupportedContractVersionError extends Error {
  readonly negotiation: VersionNegotiationResult;

  constructor(negotiation: VersionNegotiationResult) {
    super(
      `Contract ${negotiation.contractId} on "${negotiation.networkPassphrase}" ` +
        `version check failed (${negotiation.status}): ${negotiation.reason ?? "unsupported version"}`,
    );
    this.name = "UnsupportedContractVersionError";
    this.negotiation = negotiation;
  }
}

export function negotiateContractVersion(options: {
  deployedVersion: unknown;
  contractId: string;
  networkPassphrase: string;
  supportedRange?: InterfaceVersionRange;
}): VersionNegotiationResult {
  const { deployedVersion, contractId, networkPassphrase } = options;
  const supportedRange = options.supportedRange ?? SUPPORTED_INTERFACE_RANGE;

  if (!StrKey.isValidContract(contractId)) {
    throw new Error(`Invalid contractId for version negotiation: "${contractId}"`);
  }
  if (typeof networkPassphrase !== "string" || networkPassphrase.trim().length === 0) {
    throw new Error("networkPassphrase must be a non-empty string for version negotiation.");
  }

  if (typeof deployedVersion !== "number" || !Number.isInteger(deployedVersion) || deployedVersion <= 0) {
    return {
      status: "unknown",
      deployedVersion: null,
      contractId,
      networkPassphrase,
      supportedRange,
      reason: `Deployed interface version is unknown or malformed (${String(deployedVersion)}).`,
    };
  }

  if (deployedVersion < supportedRange.min) {
    return {
      status: "unsupported-older",
      deployedVersion,
      contractId,
      networkPassphrase,
      supportedRange,
      reason: `Deployed version v${deployedVersion} is older than supported range v${supportedRange.min}..v${supportedRange.max}.`,
    };
  }

  if (deployedVersion > supportedRange.max) {
    return {
      status: "unsupported-newer",
      deployedVersion,
      contractId,
      networkPassphrase,
      supportedRange,
      reason: `Deployed version v${deployedVersion} is newer than supported range v${supportedRange.min}..v${supportedRange.max}.`,
    };
  }

  return {
    status: "supported",
    deployedVersion,
    contractId,
    networkPassphrase,
    supportedRange,
    reason: null,
  };
}

export function assertSupportedContractVersion(options: {
  deployedVersion: unknown;
  contractId: string;
  networkPassphrase: string;
  supportedRange?: InterfaceVersionRange;
}): VersionNegotiationResult {
  const result = negotiateContractVersion(options);
  if (result.status !== "supported") {
    throw new UnsupportedContractVersionError(result);
  }
  return result;
}

export async function preflightContractVersion(options: {
  queryVersion: (target: { contractId: string; networkPassphrase: string }) => Promise<unknown>;
  contractId: string;
  networkPassphrase: string;
  supportedRange?: InterfaceVersionRange;
}): Promise<VersionNegotiationResult> {
  let deployedVersion: unknown;
  try {
    deployedVersion = await options.queryVersion({
      contractId: options.contractId,
      networkPassphrase: options.networkPassphrase,
    });
  } catch {
    deployedVersion = null;
  }
  return negotiateContractVersion({
    deployedVersion,
    contractId: options.contractId,
    networkPassphrase: options.networkPassphrase,
    supportedRange: options.supportedRange,
  });
}
