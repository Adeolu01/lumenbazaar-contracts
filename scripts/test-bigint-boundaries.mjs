import assert from "node:assert/strict";
import {
  decodeDomainIntFromJson,
  encodeDomainIntToJson,
  INTEGER_DOMAIN_BOUNDS,
  parseDomainInteger,
} from "../bindings/upto-session/dist/integerBounds.js";

const domains = [
  { name: "u32", field: "expires_at_ledger", allowsZero: true, allowsNegative: false },
  { name: "u64", field: "sequence_number", allowsZero: true, allowsNegative: false },
  { name: "i128", field: "signed_delta", allowsZero: true, allowsNegative: true },
  { name: "positiveI128", field: "max_amount", allowsZero: false, allowsNegative: false },
  { name: "nonNegativeI128", field: "actual_amount", allowsZero: true, allowsNegative: false },
];

for (const d of domains) {
  const { min, max } = INTEGER_DOMAIN_BOUNDS[d.name];

  // Min and max boundaries pass and round-trip through JSON helpers without float precision loss
  assert.equal(parseDomainInteger(min, d.name, d.field), min);
  assert.equal(parseDomainInteger(max, d.name, d.field), max);
  assert.equal(decodeDomainIntFromJson(encodeDomainIntToJson(max, d.name, d.field), d.name, d.field), max);
  assert.equal(decodeDomainIntFromJson(encodeDomainIntToJson(min, d.name, d.field), d.name, d.field), min);

  // One past min and one past max fail and identify the affected field
  assert.throws(
    () => parseDomainInteger(min - 1n, d.name, d.field),
    (err) => err instanceof Error && err.message.includes(d.field),
  );
  assert.throws(
    () => parseDomainInteger(max + 1n, d.name, d.field),
    (err) => err instanceof Error && err.message.includes(d.field),
  );

  // Zero and negative checks
  if (d.allowsZero) {
    assert.equal(parseDomainInteger(0n, d.name, d.field), 0n);
  } else {
    assert.throws(
      () => parseDomainInteger(0n, d.name, d.field),
      (err) => err instanceof Error && err.message.includes(d.field),
    );
  }
  if (d.allowsNegative) {
    assert.equal(parseDomainInteger(-1n, d.name, d.field), -1n);
  } else {
    assert.throws(
      () => parseDomainInteger(-1n, d.name, d.field),
      (err) => err instanceof Error && err.message.includes(d.field),
    );
  }

  // Unsafe JS Numbers, floats, NaN, Infinity, and malformed strings are rejected
  for (const unsafe of [Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1, 1.5, NaN, Infinity, "12.3", "1e5", "abc"]) {
    assert.throws(
      () => parseDomainInteger(unsafe, d.name, d.field),
      (err) => err instanceof Error && err.message.includes(d.field),
    );
  }
}

console.log(`verified bigint boundary and overflow vectors across ${domains.length} integer domains`);
