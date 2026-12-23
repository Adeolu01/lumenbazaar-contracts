// SPDX-License-Identifier: MIT OR Apache-2.0
import { Address, StrKey, xdr } from "@stellar/stellar-sdk";

export type StellarAddressKind = "account" | "contract";

export interface CanonicalAddressOptions {
  readonly expectedKind?: StellarAddressKind;
  readonly networkPassphrase?: string;
}

export function classifyStellarAddress(address: string): StellarAddressKind {
  if (typeof address !== "string" || address.length === 0) {
    throw new Error("Address must be a non-empty string.");
  }
  if (address !== address.trim() || address !== address.toUpperCase()) {
    throw new Error(`Address "${address}" must be canonical uppercase StrKey without whitespace.`);
  }
  if (StrKey.isValidEd25519PublicKey(address)) {
    return "account";
  }
  if (StrKey.isValidContract(address)) {
    return "contract";
  }
  throw new Error(`Invalid Stellar account or contract address: "${address}"`);
}

export function canonicalizeStellarAddress(
  input: string,
  options: CanonicalAddressOptions = {},
): string {
  if (options.networkPassphrase !== undefined) {
    if (typeof options.networkPassphrase !== "string" || options.networkPassphrase.trim().length === 0) {
      throw new Error("networkPassphrase must be a non-empty string when binding address checks.");
    }
  }
  const kind = classifyStellarAddress(input);
  if (options.expectedKind !== undefined && kind !== options.expectedKind) {
    throw new Error(`Expected ${options.expectedKind} address, got ${kind}: "${input}"`);
  }
  return Address.fromString(input).toString();
}

export function addressToScVal(address: string, options: CanonicalAddressOptions = {}): xdr.ScVal {
  const canonical = canonicalizeStellarAddress(address, options);
  return Address.fromString(canonical).toScVal();
}

export function addressFromScVal(scVal: xdr.ScVal, options: CanonicalAddressOptions = {}): string {
  const decoded = Address.fromScVal(scVal).toString();
  return canonicalizeStellarAddress(decoded, options);
}

export function addressToXdrBase64(address: string, options: CanonicalAddressOptions = {}): string {
  return addressToScVal(address, options).toXDR("base64");
}

export function addressFromXdrBase64(
  xdrBase64: string,
  options: CanonicalAddressOptions = {},
): string {
  if (typeof xdrBase64 !== "string" || xdrBase64.length === 0) {
    throw new Error("Address ScVal XDR must be a non-empty base64 string.");
  }
  const scVal = xdr.ScVal.fromXDR(xdrBase64, "base64");
  return addressFromScVal(scVal, options);
}
