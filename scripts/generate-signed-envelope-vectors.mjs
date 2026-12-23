import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertNoSecretMaterial,
  generateSignedEnvelopeVectors,
  renderSignedEnvelopeVectors,
  verifySignedEnvelopeVectors,
} from "./lib/signed-envelope-vectors.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const specPath = join(repoRoot, "artifacts", "spec", "upto-session.json");
const packageJsonPath = join(repoRoot, "bindings", "upto-session", "package.json");
const outputPath = join(
  repoRoot,
  "bindings",
  "upto-session",
  "test-vectors",
  "signed-envelopes.v1.json",
);
const check = process.argv.includes("--check");

const sdk = await import("../bindings/upto-session/dist/index.js");
const specText = readFileSync(specPath, "utf8").replace(/\r\n/g, "\n");
const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
const stellarSdkVersion = packageJson.dependencies?.["@stellar/stellar-sdk"] ?? "unknown";

const generated = generateSignedEnvelopeVectors({
  sdk,
  specText,
  stellarSdkVersion,
});
const rendered = renderSignedEnvelopeVectors(generated);
assertNoSecretMaterial(rendered);

const verificationErrors = verifySignedEnvelopeVectors(generated, {
  sdk,
  specText,
  committedText: rendered,
});
if (verificationErrors.length > 0) {
  throw new Error(
    `Generated signed envelope vectors failed verification:\n- ${verificationErrors.join("\n- ")}`,
  );
}

if (check) {
  if (!existsSync(outputPath)) {
    throw new Error(
      `Missing signed envelope vectors at ${outputPath}; run node scripts/generate-signed-envelope-vectors.mjs`,
    );
  }
  const committed = readFileSync(outputPath, "utf8").replace(/\r\n/g, "\n");
  assertNoSecretMaterial(committed);
  if (committed !== rendered) {
    throw new Error(
      "Signed transaction envelope vectors drifted; regenerate with node scripts/generate-signed-envelope-vectors.mjs",
    );
  }
  console.log(
    `signed transaction envelope vectors verified (${generated.vectors.length} vectors)`,
  );
} else {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, rendered, "utf8");
  console.log(
    `wrote ${generated.vectors.length} signed transaction envelope vectors to bindings/upto-session/test-vectors/signed-envelopes.v1.json`,
  );
}
