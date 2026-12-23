export class RpcCompatibilityError extends Error {}

export const SOROBAN_RPC_COMPATIBILITY_MATRIX = Object.freeze([
  {
    release: "21.x",
    protocolRange: "21",
    requiredMethods: [
      "getHealth",
      "getLatestLedger",
      "simulateTransaction",
      "sendTransaction",
      "getTransaction",
      "getLedgerEntries",
      "getEvents",
    ],
    optionalMethods: ["getVersionInfo"],
  },
  {
    release: "22.x",
    protocolRange: "22",
    requiredMethods: [
      "getHealth",
      "getLatestLedger",
      "simulateTransaction",
      "sendTransaction",
      "getTransaction",
      "getLedgerEntries",
      "getEvents",
    ],
    optionalMethods: ["getVersionInfo", "getFeeStats"],
  },
  {
    release: "23.x",
    protocolRange: "23",
    requiredMethods: [
      "getHealth",
      "getLatestLedger",
      "simulateTransaction",
      "sendTransaction",
      "getTransaction",
      "getLedgerEntries",
      "getEvents",
    ],
    optionalMethods: ["getVersionInfo", "getFeeStats", "getTransactions"],
  },
]);

const MAX_BOUNDED_FIELDS = 64;

export function parseBoundedRpcResponse(response) {
  if (response === null || typeof response !== "object" || Array.isArray(response)) {
    throw new RpcCompatibilityError("RPC response payload must be a JSON object");
  }
  const keys = Object.keys(response);
  if (keys.length > MAX_BOUNDED_FIELDS) {
    throw new RpcCompatibilityError(
      `RPC response exceeds bounded field limit (${keys.length} > ${MAX_BOUNDED_FIELDS})`,
    );
  }
  return {
    protocolVersion:
      response.protocolVersion !== undefined ? String(response.protocolVersion) : null,
    status: response.status !== undefined ? String(response.status) : null,
    unknownFieldsIgnored: keys.filter((k) => k !== "protocolVersion" && k !== "status"),
  };
}

export function validateRpcCompatibility({
  release,
  supportedMethods = [],
  response = { protocolVersion: "22", status: "healthy" },
}) {
  const row = SOROBAN_RPC_COMPATIBILITY_MATRIX.find((entry) => entry.release === release);
  if (!row) {
    throw new RpcCompatibilityError(`Unsupported Soroban RPC release "${release}"`);
  }

  const available = new Set(supportedMethods);
  const missingRequired = row.requiredMethods.filter((method) => !available.has(method));
  if (missingRequired.length > 0) {
    throw new RpcCompatibilityError(
      `RPC ${release} missing required methods: ${missingRequired.join(", ")}`,
    );
  }

  const missingOptional = row.optionalMethods.filter((method) => !available.has(method));
  const parsedResponse = parseBoundedRpcResponse(response);

  return {
    compatible: true,
    release: row.release,
    protocolRange: row.protocolRange,
    missingOptional,
    parsedResponse,
  };
}
