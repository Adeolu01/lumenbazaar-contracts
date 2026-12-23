// SPDX-License-Identifier: MIT OR Apache-2.0
// Generated source license check.
//
// Maintained as a template and copied into the generated binding by
// scripts/generate-bindings.mjs, which also stamps every top-level source file.

/** SPDX expression declared by the Cargo workspace for these sources. */
export const BINDING_SOURCE_LICENSE = "MIT OR Apache-2.0";

export const BINDING_LICENSE_HEADER = `// SPDX-License-Identifier: ${BINDING_SOURCE_LICENSE}`;

/** True only when the first line is exactly the expected SPDX header. */
export function hasBindingSourceLicense(source: unknown): boolean {
  return typeof source === "string" && source.split(/\r?\n/, 1)[0] === BINDING_LICENSE_HEADER;
}

/** @throws {Error} when `source` does not start with the expected SPDX header. */
export function assertBindingSourceLicense(source: unknown): void {
  if (!hasBindingSourceLicense(source)) {
    throw new Error(`Binding source must start with "${BINDING_LICENSE_HEADER}"`);
  }
}
