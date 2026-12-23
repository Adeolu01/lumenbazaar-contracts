// Single source of truth for the generated binding's public entry points.
// generate-bindings.mjs writes package.json from it and the import tests
// exercise every row, so the two cannot drift apart.

/**
 * `sdkFree` entry points must never pull @stellar/stellar-sdk into a consumer
 * bundle. `exports` lists the runtime names each entry point guarantees.
 */
export const BINDING_ENTRY_POINTS = Object.freeze(
  [
    {
      subpath: ".",
      module: "index",
      sdkFree: false,
      exports: ["Client", "ContractError", "deriveSessionId", "createValidatedClient"],
    },
    {
      subpath: "./errors",
      module: "contractErrors",
      sdkFree: true,
      exports: ["CONTRACT_ERROR_CODES", "decodeContractError", "isContractError"],
    },
    {
      subpath: "./session-id",
      module: "sessionId",
      sdkFree: false,
      exports: ["deriveSessionId", "deriveSessionIdPreimage", "validateSessionIdInput"],
    },
    {
      subpath: "./usage-receipt",
      module: "usageReceipt",
      sdkFree: false,
      exports: ["canonicalizeUsageReceipt", "hashUsageReceipt", "parseCanonicalUsageReceipt"],
    },
    {
      subpath: "./simulation",
      module: "simulation",
      sdkFree: true,
      exports: ["simulateContractCall"],
    },
    {
      subpath: "./transaction-evidence",
      module: "transactionEvidence",
      sdkFree: false,
      exports: ["submitWithEvidence", "assertConfirmedEvidence", "resolveEvidenceNetwork"],
    },
    {
      subpath: "./client-validation",
      module: "clientValidation",
      sdkFree: false,
      exports: ["createValidatedClient", "validateClientIdentity"],
    },
    {
      subpath: "./export-matrix",
      module: "exportMatrix",
      sdkFree: true,
      exports: ["BINDING_EXPORT_MATRIX", "resolveBindingEntryPoint"],
    },
  ].map((entry) => Object.freeze({ ...entry, exports: Object.freeze(entry.exports) })),
);

export function bindingPackageExports() {
  return Object.fromEntries(
    BINDING_ENTRY_POINTS.map(({ subpath, module }) => {
      const esm = `./dist/${module}.js`;
      return [
        subpath,
        {
          import: { types: `./dist/${module}.d.ts`, default: esm },
          require: { types: `./dist/cjs/${module}.d.ts`, default: `./dist/cjs/${module}.js` },
          default: esm,
        },
      ];
    }),
  );
}

/** Applies every hand-maintained package.json field on top of the CLI template. */
export function applyBindingPackageManifest(packageJson) {
  return {
    ...packageJson,
    exports: bindingPackageExports(),
    main: "./dist/cjs/index.js",
    // Only the root entry has an import-time side effect (the window.Buffer shim).
    sideEffects: ["./dist/index.js", "./dist/cjs/index.js"],
    scripts: {
      ...packageJson.scripts,
      build: "tsc && node ../../scripts/build-binding-cjs.mjs",
      prepack:
        "node ../../scripts/generate-binding-attestation.mjs && node ../../scripts/verify-binding-attestation.mjs",
    },
    dependencies: { ...packageJson.dependencies, "@stellar/stellar-sdk": "17.2.1" },
    devDependencies: { ...packageJson.devDependencies, esbuild: "0.25.12" },
  };
}

/** Markdown lines appended to the generated binding README. */
export function bindingEntryPointDocs() {
  return [
    "## Entry Points (ESM and CommonJS)",
    "",
    "Every entry point below resolves under both `import` and `require`, with its own type declarations. Entry points marked SDK-free never pull `@stellar/stellar-sdk` into a consumer bundle.",
    "",
    "| Import path | SDK-free | Guaranteed exports |",
    "| --- | --- | --- |",
    ...BINDING_ENTRY_POINTS.map(({ subpath, sdkFree, exports }) => {
      const names = exports.map((name) => `\`${name}\``).join(", ");
      return `| \`upto-session${subpath.slice(1)}\` | ${sdkFree ? "yes" : "no"} | ${names} |`;
    }),
    "",
    "Failure behavior:",
    "",
    "- Importing any other subpath fails at resolution with `ERR_PACKAGE_PATH_NOT_EXPORTED`; `resolveBindingEntryPoint` throws for it.",
    "- `createValidatedClient` throws before a client exists (and before any RPC call) when the contract ID, network passphrase or manifest hash is malformed or does not match the deployment.",
    "- ESM and CommonJS builds are separate module instances. Do not mix them in one process if you rely on `instanceof` (for example `EvidenceError`).",
    "- For a small bundle, import from a subpath. The root entry re-exports the whole Stellar SDK and installs a `window.Buffer` shim.",
    "",
  ];
}
