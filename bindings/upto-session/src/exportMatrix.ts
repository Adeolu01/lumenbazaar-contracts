// SPDX-License-Identifier: MIT OR Apache-2.0
/**
 * Public entry points of this package. Every entry is available to both
 * `import` and `require`. Importing any other subpath fails at resolution time
 * with `ERR_PACKAGE_PATH_NOT_EXPORTED`, before any contract code runs.
 */
export type BindingSubpath =
  | "."
  | "./errors"
  | "./session-id"
  | "./usage-receipt"
  | "./simulation"
  | "./transaction-evidence"
  | "./client-validation"
  | "./export-matrix";

export interface BindingEntryPoint {
  readonly subpath: BindingSubpath;
  /** True when bundling this entry point never pulls in @stellar/stellar-sdk. */
  readonly sdkFree: boolean;
}

export const BINDING_EXPORT_MATRIX: readonly BindingEntryPoint[] = Object.freeze(
  (
    [
      [".", false],
      ["./errors", true],
      ["./session-id", false],
      ["./usage-receipt", false],
      ["./simulation", true],
      ["./transaction-evidence", false],
      ["./client-validation", false],
      ["./export-matrix", true],
    ] as const
  ).map(([subpath, sdkFree]) => Object.freeze({ subpath, sdkFree })),
);

/** Returns the entry point for `subpath`, or throws for anything not exported. */
export function resolveBindingEntryPoint(subpath: string): BindingEntryPoint {
  const entry = BINDING_EXPORT_MATRIX.find((candidate) => candidate.subpath === subpath);
  if (!entry) {
    throw new Error(`Unsupported binding entry point: ${JSON.stringify(subpath)}`);
  }
  return entry;
}
