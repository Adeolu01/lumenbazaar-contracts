// SPDX-License-Identifier: MIT OR Apache-2.0
// Event discriminant helpers for upto-session contract events.
//
// Maintained as a template and copied into the generated binding by
// scripts/generate-bindings.mjs. scripts/test-binding-helpers.mjs fails if this
// table drifts from the frozen interface fixture or the contract source.
import { Networks, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";

/**
 * Every v3 event: its prefix topic, indexed topic field and the `event_version`
 * this release emits.
 */
export const CONTRACT_EVENTS = Object.freeze({
  AdminRotationAccepted: { topic: "admin_rotation_accepted", indexedField: "new_admin", version: 3 },
  AdminRotationCancelled: { topic: "admin_rotation_cancelled", indexedField: "pending_admin", version: 3 },
  AdminRotationProposed: { topic: "admin_rotation_proposed", indexedField: "pending_admin", version: 3 },
  AssetActivated: { topic: "asset_activated", indexedField: "asset", version: 3 },
  AssetDeprecated: { topic: "asset_deprecated", indexedField: "asset", version: 3 },
  AssetExposureCeilingUpdated: { topic: "asset_exposure_ceiling_updated", indexedField: "asset", version: 3 },
  AssetRemoved: { topic: "asset_removed", indexedField: "asset", version: 3 },
  AssetSessionCapUpdated: { topic: "asset_session_cap_updated", indexedField: "asset", version: 3 },
  BuyerExposureCeilingUpdated: { topic: "buyer_exposure_ceiling_updated", indexedField: "asset", version: 3 },
  CapIncreaseCancelled: { topic: "cap_increase_cancelled", indexedField: "asset", version: 3 },
  CapIncreaseProposed: { topic: "cap_increase_proposed", indexedField: "asset", version: 3 },
  CreationPaused: { topic: "creation_paused", indexedField: "admin", version: 3 },
  CreationResumed: { topic: "creation_resumed", indexedField: "admin", version: 3 },
  MaxBuyerOpenSessionsUpdated: { topic: "max_buyer_open_sessions_updated", indexedField: "admin", version: 1 },
  MaxSellerOpenSessionsUpdated: { topic: "max_seller_open_sessions_updated", indexedField: "admin", version: 1 },
  SellerExposureCeilingUpdated: { topic: "seller_exposure_ceiling_updated", indexedField: "asset", version: 1 },
  SessionCancelled: { topic: "session_cancelled", indexedField: "session_id", version: 2 },
  SessionCapReduced: { topic: "session_cap_reduced", indexedField: "session_id", version: 1 },
  SessionCreated: { topic: "session_created", indexedField: "session_id", version: 2 },
  SessionExpiryExtended: { topic: "session_expiry_extended", indexedField: "session_id", version: 2 },
  SessionRecovered: { topic: "session_recovered", indexedField: "session_id", version: 2 },
  SessionRejected: { topic: "session_rejected", indexedField: "session_id", version: 2 },
  SessionSettled: { topic: "session_settled", indexedField: "session_id", version: 2 },
  SurplusRecovered: { topic: "surplus_recovered", indexedField: "asset", version: 3 },
} as const);

export type ContractEventName = keyof typeof CONTRACT_EVENTS;
export type ContractEventTopic = (typeof CONTRACT_EVENTS)[ContractEventName]["topic"];

export type EventDecodeErrorCode =
  | "unsupported_network"
  | "wrong_network"
  | "wrong_contract"
  | "failed_call"
  | "malformed"
  | "unknown_event"
  | "unsupported_version";

export class EventDecodeError extends Error {
  readonly code: EventDecodeErrorCode;

  constructor(code: EventDecodeErrorCode, message: string) {
    super(message);
    this.name = "EventDecodeError";
    this.code = code;
  }
}

/** Structurally compatible with an `rpc.Server.getEvents` entry; XDR may be base64. */
export interface RawContractEvent {
  type?: string;
  contractId?: string | { toString(): string };
  inSuccessfulContractCall?: boolean;
  topic: ReadonlyArray<xdr.ScVal | string>;
  value: xdr.ScVal | string;
}

export interface EventExpectation {
  /** Contract ID from the deployment manifest. */
  contractId: string;
  /** Network of the deployment manifest. */
  networkPassphrase: string;
  /** Network the event was read from, as reported by that RPC (`getNetwork`). */
  sourceNetworkPassphrase: string;
}

export interface ContractEventDiscriminant {
  name: ContractEventName;
  topic: ContractEventTopic;
  version: number;
  /** `value` is a G/C strkey, or 64 lowercase hex characters for `session_id`. */
  indexed: { field: string; value: string };
}

const NAMES_BY_TOPIC: ReadonlyMap<string, ContractEventName> = new Map(
  (Object.keys(CONTRACT_EVENTS) as ContractEventName[]).map((name) => [CONTRACT_EVENTS[name].topic, name]),
);

/** Returns the event name for a prefix topic, or `undefined` if it is not a v3 topic. */
export function contractEventName(topic: string): ContractEventName | undefined {
  return NAMES_BY_TOPIC.get(topic);
}

/**
 * Identifies an event from the expected contract and network. It checks the
 * topics and `event_version` only; other data fields are not validated.
 *
 * @throws {EventDecodeError} for any input it cannot positively identify.
 */
export function decodeContractEvent(event: RawContractEvent, expected: EventExpectation): ContractEventDiscriminant {
  if (!expected.networkPassphrase || expected.networkPassphrase === Networks.PUBLIC) {
    throw new EventDecodeError("unsupported_network", "A non-pubnet network passphrase is required");
  }
  if (expected.sourceNetworkPassphrase !== expected.networkPassphrase) {
    throw new EventDecodeError("wrong_network", "Event was read from a different network than the deployment");
  }
  if (!StrKey.isValidContract(expected.contractId) || event?.contractId?.toString() !== expected.contractId) {
    throw new EventDecodeError("wrong_contract", "Event contract ID does not match the deployment");
  }
  if (event.type !== undefined && event.type !== "contract") {
    throw new EventDecodeError("malformed", "Not a contract event");
  }
  if (event.inSuccessfulContractCall === false) {
    throw new EventDecodeError("failed_call", "Event was emitted by a failed contract call");
  }
  if (!Array.isArray(event.topic) || event.topic.length !== 2) {
    throw new EventDecodeError("malformed", "Expected a prefix topic and one indexed topic");
  }

  const prefix = toScVal(event.topic[0]);
  if (prefix.type !== "scvSymbol") {
    throw new EventDecodeError("malformed", "Prefix topic is not a symbol");
  }
  const topic = String(scValToNative(prefix));
  const name = contractEventName(topic);
  if (name === undefined) {
    throw new EventDecodeError("unknown_event", "Unknown event topic");
  }
  const layout = CONTRACT_EVENTS[name];

  const version = readVersion(toScVal(event.value));
  if (version !== layout.version) {
    throw new EventDecodeError("unsupported_version", `Unsupported ${name} event_version ${version}`);
  }

  return {
    name,
    topic: layout.topic,
    version,
    indexed: { field: layout.indexedField, value: readIndexed(layout.indexedField, toScVal(event.topic[1])) },
  };
}

function toScVal(input: xdr.ScVal | string): xdr.ScVal {
  try {
    const value = typeof input === "string" ? xdr.ScVal.fromXDR(input, "base64") : input;
    if (typeof value?.type === "string") {
      return value;
    }
  } catch {
    // Reported below without echoing the untrusted payload.
  }
  throw new EventDecodeError("malformed", "Invalid ScVal XDR");
}

function readIndexed(field: string, value: xdr.ScVal): string {
  if (field === "session_id") {
    if (value.type === "scvBytes") {
      const bytes = scValToNative(value) as Uint8Array;
      if (bytes.length === 32) {
        return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
      }
    }
  } else if (value.type === "scvAddress") {
    const address = String(scValToNative(value));
    if (StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)) {
      return address;
    }
  }
  throw new EventDecodeError("malformed", `Invalid indexed topic for ${field}`);
}

function readVersion(data: xdr.ScVal): number {
  if (data.type === "scvMap") {
    const version: unknown = (scValToNative(data) as Record<string, unknown>).event_version;
    if (typeof version === "number") {
      return version;
    }
  }
  throw new EventDecodeError("malformed", "Event data has no numeric event_version");
}
