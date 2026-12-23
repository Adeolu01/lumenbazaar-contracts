// SPDX-License-Identifier: MIT OR Apache-2.0
export type IntegerDomainName =
  | "u32"
  | "u64"
  | "i128"
  | "positiveI128"
  | "nonNegativeI128";

export interface IntegerDomainBounds {
  readonly min: bigint;
  readonly max: bigint;
}

export const INTEGER_DOMAIN_BOUNDS: Readonly<Record<IntegerDomainName, IntegerDomainBounds>> =
  Object.freeze({
    u32: { min: 0n, max: 4_294_967_295n },
    u64: { min: 0n, max: 18_446_744_073_709_551_615n },
    i128: { min: -(1n << 127n), max: (1n << 127n) - 1n },
    positiveI128: { min: 1n, max: (1n << 127n) - 1n },
    nonNegativeI128: { min: 0n, max: (1n << 127n) - 1n },
  });

const INTEGER_STRING_PATTERN = /^-?\d+$/;

export function parseDomainInteger(
  value: unknown,
  domain: IntegerDomainName,
  fieldName: string,
): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(
        `${fieldName} (${domain}) received unsafe or non-integer number ${String(value)}; pass a bigint or exact integer string.`,
      );
    }
    parsed = BigInt(value);
  } else if (typeof value === "string") {
    if (!INTEGER_STRING_PATTERN.test(value)) {
      throw new Error(`${fieldName} (${domain}) must be a base-10 integer string, got "${value}".`);
    }
    parsed = BigInt(value);
  } else {
    throw new Error(`${fieldName} (${domain}) must be a bigint, safe integer, or integer string.`);
  }

  const bounds =
    domain === "u32"
      ? INTEGER_DOMAIN_BOUNDS.u32
      : domain === "u64"
        ? INTEGER_DOMAIN_BOUNDS.u64
        : domain === "i128"
          ? INTEGER_DOMAIN_BOUNDS.i128
          : domain === "positiveI128"
            ? INTEGER_DOMAIN_BOUNDS.positiveI128
            : INTEGER_DOMAIN_BOUNDS.nonNegativeI128;

  if (parsed < bounds.min || parsed > bounds.max) {
    throw new Error(
      `${fieldName} (${domain}) value ${parsed.toString()} is out of bounds [${bounds.min.toString()}, ${bounds.max.toString()}].`,
    );
  }
  return parsed;
}

export function encodeDomainIntToJson(
  value: unknown,
  domain: IntegerDomainName,
  fieldName: string,
): string {
  return parseDomainInteger(value, domain, fieldName).toString();
}

export function decodeDomainIntFromJson(
  raw: unknown,
  domain: IntegerDomainName,
  fieldName: string,
): bigint {
  if (typeof raw !== "string") {
    throw new Error(`${fieldName} (${domain}) JSON representation must be a decimal string.`);
  }
  return parseDomainInteger(raw, domain, fieldName);
}
