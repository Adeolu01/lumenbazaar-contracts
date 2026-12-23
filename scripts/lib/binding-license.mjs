// License stamping and checking for the generated upto-session binding sources.
// The Cargo workspace `license` field is the single source of truth.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HEADER_PREFIX = "// SPDX-License-Identifier: ";

export function readWorkspaceLicense(repoRoot) {
  const manifest = readFileSync(join(repoRoot, "Cargo.toml"), "utf8");
  const section = manifest.split(/^\[workspace\.package\]\s*$/m)[1]?.split(/^\[/m)[0];
  const license = section?.match(/^license\s*=\s*"([^"]+)"/m)?.[1];
  if (!license) {
    throw new Error("Cargo.toml [workspace.package] does not declare a license");
  }
  return license;
}

export function withLicenseHeader(source, license) {
  const body = source.startsWith(HEADER_PREFIX) ? source.slice(source.indexOf("\n") + 1) : source;
  return `${HEADER_PREFIX}${license}\n${body}`;
}

function sourceFiles(packageDir) {
  return readdirSync(join(packageDir, "src"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(packageDir, "src", entry.name))
    .sort();
}

/** Stamps every top-level source file of the binding package. */
export function stampBindingSources(packageDir, license) {
  for (const path of sourceFiles(packageDir)) {
    writeFileSync(path, withLicenseHeader(readFileSync(path, "utf8"), license), "utf8");
  }
}

/** Returns one message per violation; an empty array means the package passes. */
export function findLicenseViolations(packageDir, license) {
  const violations = [];
  const declared = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).license;
  if (declared !== license) {
    violations.push(`package.json license is ${JSON.stringify(declared)}, expected ${JSON.stringify(license)}`);
  }
  const files = sourceFiles(packageDir);
  if (files.length === 0) {
    violations.push("no binding source files found");
  }
  for (const path of files) {
    if (readFileSync(path, "utf8").split(/\r?\n/, 1)[0] !== `${HEADER_PREFIX}${license}`) {
      violations.push(`${path}: missing or wrong SPDX header`);
    }
  }
  return violations;
}
