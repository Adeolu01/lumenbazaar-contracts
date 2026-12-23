import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

export const SBOM_BOM_FORMAT = "CycloneDX";
export const SBOM_SPEC_VERSION = "1.5";
export const PROVENANCE_SCHEMA_VERSION = 1;
export const BUILDER_DOCKERFILE_PATH = "Dockerfile.reproducible";
export const BUILDER_IMAGE_DIGEST_FIELD = "builderImage.imageDigest";

const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const IMMUTABLE_IMAGE_REF_PATTERN = /^[^\s@]+@(sha256:[0-9a-f]{64})$/;

export function validateImageDigest(digest, label = "builder image digest") {
  if (typeof digest !== "string" || !IMAGE_DIGEST_PATTERN.test(digest.trim())) {
    throw new Error(
      `Invalid ${label}: expected canonical sha256:<64-hex> digest (mutable image tags alone are rejected).`,
    );
  }
  return digest.trim();
}

export function parseImmutableImageRef(imageRef, label = "builder image") {
  if (typeof imageRef !== "string" || imageRef.trim() === "") {
    throw new Error(`Missing ${label} reference; expected an immutable reference with @sha256:<64-hex>.`);
  }
  const trimmed = imageRef.trim();
  const match = trimmed.match(IMMUTABLE_IMAGE_REF_PATTERN);
  if (match === null) {
    throw new Error(
      `Mutable or untagged ${label} reference "${trimmed}" is rejected for release evidence; pin an immutable @sha256:<64-hex> digest.`,
    );
  }
  return { imageRef: trimmed, imageDigest: match[1] };
}

export function parseBuilderDockerfile(text, dockerfilePath = BUILDER_DOCKERFILE_PATH) {
  const normalized = String(text).replace(/\r\n/g, "\n");
  const dockerfileSha256 = sha256Hex(normalized);
  const fromRefs = [];

  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const match = line.match(/^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+\S+)?$/i);
    if (match !== null) {
      fromRefs.push(match[1]);
    }
  }

  if (fromRefs.length === 0) {
    throw new Error(`${dockerfilePath} does not contain a FROM instruction.`);
  }

  let finalStage = null;
  for (const ref of fromRefs) {
    finalStage = parseImmutableImageRef(ref, `${dockerfilePath} base image`);
  }

  return {
    dockerfile: dockerfilePath,
    dockerfileSha256,
    baseImageRef: finalStage.imageRef,
    baseImageDigest: finalStage.imageDigest,
  };
}

export function readBuilderImage(repoRoot, options = {}) {
  const dockerfilePath = join(repoRoot, BUILDER_DOCKERFILE_PATH);
  const dockerfileText = readFileSync(dockerfilePath, "utf8");
  const parsed = parseBuilderDockerfile(dockerfileText, BUILDER_DOCKERFILE_PATH);

  const requestedRef = options.imageRef ?? process.env.LUMENBAZAAR_BUILDER_IMAGE ?? null;
  const requestedDigest = options.imageDigest ?? process.env.LUMENBAZAAR_BUILDER_IMAGE_DIGEST ?? null;

  let imageRef = parsed.baseImageRef;
  let imageDigest = parsed.baseImageDigest;

  if (requestedRef !== null) {
    const immutable = parseImmutableImageRef(requestedRef, "builder image");
    imageRef = immutable.imageRef;
    imageDigest = immutable.imageDigest;
    if (requestedDigest !== null) {
      const validatedDigest = validateImageDigest(requestedDigest, "builder image digest");
      if (validatedDigest !== imageDigest) {
        throw new Error(
          `Builder image digest ${validatedDigest} does not match reference digest ${imageDigest}.`,
        );
      }
    }
  } else if (requestedDigest !== null) {
    imageDigest = validateImageDigest(requestedDigest, "builder image digest");
    imageRef =
      imageDigest === parsed.baseImageDigest
        ? parsed.baseImageRef
        : `lumenbazaar-reproducible-builder@${imageDigest}`;
  }

  return {
    dockerfile: parsed.dockerfile,
    dockerfileSha256: parsed.dockerfileSha256,
    baseImageRef: parsed.baseImageRef,
    baseImageDigest: parsed.baseImageDigest,
    imageRef,
    imageDigest,
  };
}

export function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

// Parses the subset of Cargo.lock that records package identity, registry
// source, checksum, and direct dependencies. It intentionally ignores the
// header keys so a missing or unparsable lockfile fails loudly instead of
// producing a silently empty SBOM.
export function parseCargoLock(text) {
  const normalized = String(text).replace(/\r\n/g, "\n");
  const packages = [];
  let current = null;
  let inDependencies = false;

  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.trim();
    if (line === "[[package]]") {
      current = {
        name: "",
        version: "",
        source: null,
        checksum: null,
        dependencies: [],
      };
      packages.push(current);
      inDependencies = false;
      continue;
    }
    if (current === null) {
      continue;
    }
    let match;
    if ((match = line.match(/^name = "(.*)"$/)) !== null) {
      current.name = match[1];
    } else if ((match = line.match(/^version = "(.*)"$/)) !== null) {
      current.version = match[1];
    } else if ((match = line.match(/^source = "(.*)"$/)) !== null) {
      current.source = match[1];
    } else if ((match = line.match(/^checksum = "(.*)"$/)) !== null) {
      current.checksum = match[1];
    } else if (line === "dependencies = [") {
      inDependencies = true;
    } else if (inDependencies) {
      if (line === "]") {
        inDependencies = false;
      } else if ((match = line.match(/^"(.*?)",?$/)) !== null) {
        current.dependencies.push(match[1]);
      }
    }
  }

  if (packages.length === 0) {
    throw new Error("Cargo.lock did not contain any [[package]] entries.");
  }
  for (const entry of packages) {
    if (entry.name === "" || entry.version === "") {
      throw new Error("Cargo.lock contains a package without a name or version.");
    }
  }
  return packages;
}

export function cargoPurl(name, version) {
  return `pkg:cargo/${name}@${version}`;
}

export function isWorkspacePackage(entry) {
  return entry.source === null;
}

export function buildCycloneDxSbom({ packages, repository, sourceCommit, lockfile, toolchain, builderImage }) {
  const components = packages
    .map((entry) => {
      const component = {
        type: "library",
        "bom-ref": cargoPurl(entry.name, entry.version),
        name: entry.name,
        version: entry.version,
        purl: cargoPurl(entry.name, entry.version),
        properties: [],
      };
      if (entry.checksum !== null) {
        component.hashes = [{ alg: "SHA-256", content: entry.checksum }];
      }
      if (isWorkspacePackage(entry)) {
        component.properties.push({ name: "lumenbazaar:workspace", value: "true" });
      } else {
        component.properties.push({ name: "lumenbazaar:source", value: entry.source });
      }
      return component;
    })
    .sort((left, right) => (left.purl < right.purl ? -1 : left.purl > right.purl ? 1 : 0));

  const metadataProperties = [
    { name: "lumenbazaar:repository", value: repository },
    { name: "lumenbazaar:sourceCommit", value: sourceCommit },
    { name: "lumenbazaar:lockfilePath", value: lockfile.path },
    { name: "lumenbazaar:lockfileSha256", value: lockfile.sha256 },
    { name: "lumenbazaar:rust", value: toolchain.rust },
    { name: "lumenbazaar:wasmTarget", value: toolchain.wasmTarget },
    { name: "lumenbazaar:sorobanSdk", value: toolchain.sorobanSdk },
    { name: "lumenbazaar:stellarCli", value: toolchain.stellarCli },
    { name: "lumenbazaar:node", value: toolchain.node },
  ];
  if (builderImage !== undefined) {
    const validatedDigest = validateImageDigest(builderImage.imageDigest, BUILDER_IMAGE_DIGEST_FIELD);
    metadataProperties.push(
      { name: "lumenbazaar:builderImageDigest", value: validatedDigest },
      { name: "lumenbazaar:dockerfileSha256", value: builderImage.dockerfileSha256 },
    );
  }

  return {
    bomFormat: SBOM_BOM_FORMAT,
    specVersion: SBOM_SPEC_VERSION,
    version: 1,
    metadata: {
      component: {
        type: "application",
        name: "lumenbazaar-contracts",
        version: toolchain.contractVersion,
      },
      properties: metadataProperties,
    },
    components,
  };
}

export function buildProvenance({
  repository,
  sourceCommit,
  lockfile,
  toolchain,
  builderImage,
  workspaceCrates,
  artifacts,
}) {
  if (!builderImage || typeof builderImage !== "object") {
    throw new Error(`Missing builderImage metadata; ${BUILDER_IMAGE_DIGEST_FIELD} is required.`);
  }
  const immutableRef = parseImmutableImageRef(builderImage.imageRef, "builder image");
  const imageDigest = validateImageDigest(builderImage.imageDigest, BUILDER_IMAGE_DIGEST_FIELD);
  if (immutableRef.imageDigest !== imageDigest) {
    throw new Error(
      `Builder image digest ${imageDigest} does not match imageRef digest ${immutableRef.imageDigest}.`,
    );
  }
  const immutableBaseRef = parseImmutableImageRef(builderImage.baseImageRef, "builder base image");
  const baseImageDigest = validateImageDigest(builderImage.baseImageDigest, "builderImage.baseImageDigest");
  if (immutableBaseRef.imageDigest !== baseImageDigest) {
    throw new Error(
      `Builder base image digest ${baseImageDigest} does not match baseImageRef digest ${immutableBaseRef.imageDigest}.`,
    );
  }

  const canonicalBuilderImage = {
    dockerfile: builderImage.dockerfile ?? BUILDER_DOCKERFILE_PATH,
    dockerfileSha256: builderImage.dockerfileSha256,
    baseImageRef: immutableBaseRef.imageRef,
    baseImageDigest,
    imageRef: immutableRef.imageRef,
    imageDigest,
  };

  return {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    generator: "scripts/generate-provenance.mjs",
    source: { repository, commit: sourceCommit },
    lockfile,
    toolchain,
    builderImage: canonicalBuilderImage,
    workspaceCrates: [...workspaceCrates].sort(),
    artifacts: [...artifacts]
      .map((artifact) => ({
        ...artifact,
        builderImageDigest: artifact.builderImageDigest ?? imageDigest,
      }))
      .sort((left, right) => (left.name < right.name ? -1 : 1)),
  };
}

export function verifyProvenance({
  provenance,
  sbom,
  packages,
  lockfileSha256,
  toolchain,
  builderImage,
  artifacts,
  expectedWasmFiles,
}) {
  const failures = [];

  if (provenance.schemaVersion !== PROVENANCE_SCHEMA_VERSION) {
    failures.push(`unsupported provenance schema version ${provenance.schemaVersion}`);
  }
  if (typeof provenance.source?.commit !== "string" || provenance.source.commit.trim() === "") {
    failures.push("provenance is missing a source commit");
  }
  if (provenance.lockfile?.sha256 !== lockfileSha256) {
    failures.push("lockfile digest does not match the current Cargo.lock");
  }
  for (const key of ["rust", "wasmTarget", "sorobanSdk", "stellarCli", "node"]) {
    if (provenance.toolchain?.[key] !== toolchain[key]) {
      failures.push(`toolchain field ${key} does not match the pinned toolchain`);
    }
  }

  const recordedBuilder = provenance.builderImage;
  let recordedImageDigest = null;
  if (!recordedBuilder || typeof recordedBuilder !== "object") {
    failures.push(`provenance is missing ${BUILDER_IMAGE_DIGEST_FIELD}`);
  } else {
    if (
      typeof recordedBuilder.imageDigest !== "string" ||
      !IMAGE_DIGEST_PATTERN.test(recordedBuilder.imageDigest)
    ) {
      failures.push(
        `provenance ${BUILDER_IMAGE_DIGEST_FIELD} must be an immutable sha256:<64-hex> digest (mutable tags alone are rejected)`,
      );
    } else {
      recordedImageDigest = recordedBuilder.imageDigest;
    }

    const refMatch =
      typeof recordedBuilder.imageRef === "string"
        ? recordedBuilder.imageRef.match(IMMUTABLE_IMAGE_REF_PATTERN)
        : null;
    if (refMatch === null) {
      failures.push(
        "provenance builderImage.imageRef must include an immutable @sha256:<64-hex> digest (mutable image tags alone are rejected)",
      );
    } else if (recordedImageDigest !== null && refMatch[1] !== recordedImageDigest) {
      failures.push(
        `provenance builderImage.imageRef digest does not match ${BUILDER_IMAGE_DIGEST_FIELD}`,
      );
    }

    const baseRefMatch =
      typeof recordedBuilder.baseImageRef === "string"
        ? recordedBuilder.baseImageRef.match(IMMUTABLE_IMAGE_REF_PATTERN)
        : null;
    if (baseRefMatch === null) {
      failures.push(
        "provenance builderImage.baseImageRef must include an immutable @sha256:<64-hex> digest",
      );
    } else if (recordedBuilder.baseImageDigest !== baseRefMatch[1]) {
      failures.push("provenance builderImage.baseImageDigest does not match baseImageRef digest");
    }

    if (builderImage) {
      if (recordedBuilder.dockerfile !== builderImage.dockerfile) {
        failures.push(`provenance builderImage.dockerfile does not match ${builderImage.dockerfile}`);
      }
      if (recordedBuilder.dockerfileSha256 !== builderImage.dockerfileSha256) {
        failures.push("provenance builderImage.dockerfileSha256 does not match Dockerfile.reproducible");
      }
      if (recordedBuilder.baseImageDigest !== builderImage.baseImageDigest) {
        failures.push(
          "provenance builderImage.baseImageDigest does not match Dockerfile.reproducible",
        );
      }
      if (recordedImageDigest !== null && recordedImageDigest !== builderImage.imageDigest) {
        failures.push(
          `provenance ${BUILDER_IMAGE_DIGEST_FIELD} (${recordedImageDigest}) does not match expected builder image digest (${builderImage.imageDigest})`,
        );
      }
    }
  }

  const recordedNames = new Set();
  for (const artifact of provenance.artifacts ?? []) {
    recordedNames.add(artifact.name);
    const observed = artifacts.find((entry) => entry.name === artifact.name);
    if (observed === undefined) {
      failures.push(`provenance references missing artifact ${artifact.name}`);
      continue;
    }
    if (observed.sha256 !== artifact.sha256) {
      failures.push(`artifact ${artifact.name} checksum does not match the built WASM`);
    }
    if (observed.sizeBytes !== artifact.sizeBytes) {
      failures.push(`artifact ${artifact.name} size does not match the built WASM`);
    }
    if (artifact.lockfileSha256 !== lockfileSha256) {
      failures.push(`artifact ${artifact.name} is not bound to the current lockfile`);
    }
    if (artifact.sourceCommit !== provenance.source.commit) {
      failures.push(`artifact ${artifact.name} is not bound to the recorded source commit`);
    }
    if (artifact.toolchain?.rust !== toolchain.rust) {
      failures.push(`artifact ${artifact.name} is not bound to the recorded toolchain`);
    }
    if (
      recordedImageDigest !== null &&
      artifact.builderImageDigest !== recordedImageDigest
    ) {
      failures.push(
        `artifact ${artifact.name} is not bound to ${BUILDER_IMAGE_DIGEST_FIELD}`,
      );
    }
  }

  for (const name of expectedWasmFiles) {
    if (!recordedNames.has(name)) {
      failures.push(`built WASM ${name} has no provenance entry`);
    }
  }
  if (recordedNames.size === 0) {
    failures.push("provenance records no released artifacts");
  }

  const components = sbom.components ?? [];
  if (sbom.bomFormat !== SBOM_BOM_FORMAT || sbom.specVersion !== SBOM_SPEC_VERSION) {
    failures.push("SBOM is not a supported CycloneDX document");
  }
  if (recordedImageDigest !== null) {
    const sbomBuilderDigest = sbom.metadata?.properties?.find(
      (property) => property.name === "lumenbazaar:builderImageDigest",
    )?.value;
    if (sbomBuilderDigest !== recordedImageDigest) {
      failures.push(`SBOM metadata does not match ${BUILDER_IMAGE_DIGEST_FIELD}`);
    }
  }
  if (components.length !== packages.length) {
    failures.push(
      `SBOM lists ${components.length} components but Cargo.lock has ${packages.length} packages`,
    );
  }
  const componentPurls = new Set(components.map((component) => component.purl));
  for (const entry of packages) {
    if (!componentPurls.has(cargoPurl(entry.name, entry.version))) {
      failures.push(`SBOM is missing transitive crate ${cargoPurl(entry.name, entry.version)}`);
    }
  }
  const workspaceExpectations = packages.filter(isWorkspacePackage);
  for (const entry of workspaceExpectations) {
    const match = components.find((component) => component.purl === cargoPurl(entry.name, entry.version));
    const isWorkspace = match?.properties?.some(
      (property) => property.name === "lumenbazaar:workspace" && property.value === "true",
    );
    if (!isWorkspace) {
      failures.push(`SBOM does not mark workspace crate ${entry.name} as first-party`);
    }
  }

  return failures;
}

export function readLockfile(repoRoot) {
  const path = join(repoRoot, "Cargo.lock");
  const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  return { path: "Cargo.lock", text, sha256: sha256Hex(text), packages: parseCargoLock(text) };
}

export function readToolchain(repoRoot) {
  const toolchainText = readFileSync(join(repoRoot, "rust-toolchain.toml"), "utf8");
  const channel = matchRustValue(toolchainText, "channel") ?? "unknown";
  const targets = parseRustArray(toolchainText, "targets");
  const cargoToml = readFileSync(join(repoRoot, "Cargo.toml"), "utf8");
  const sorobanSdk = matchTomlValue(cargoToml, "soroban-sdk") ?? "unknown";
  const lockText = readFileSync(join(repoRoot, "Cargo.lock"), "utf8");
  const contractVersion = matchLockVersion(lockText, "upto-session") ?? "unknown";
  return {
    rust: channel,
    wasmTarget: targets[0] ?? "unknown",
    sorobanSdk,
    stellarCli: "28.0.0",
    node: process.env.LUMENBAZAAR_PROVENANCE_NODE ?? "22.12.0",
    contractVersion,
  };
}

function matchRustValue(text, key) {
  const match = text.match(new RegExp(`^${key}\\s*=\\s*"(.*)"`, "m"));
  return match?.[1] ?? null;
}

function parseRustArray(text, key) {
  const match = text.match(new RegExp(`^${key}\\s*=\\s*\\[(.*)\\]`, "ms"));
  if (match === null) {
    return [];
  }
  return [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
}

function matchTomlValue(text, key) {
  const match = text.match(new RegExp(`^${key.replace("-", "\\-")}\\s*=\\s*"(.*)"`, "m"));
  return match?.[1] ?? null;
}

function matchLockVersion(lockText, packageName) {
  const pattern = new RegExp(`\\[\\[package\\]\\]\\s*\\nname = "${packageName}"\\s*\\nversion = "(.*)"`);
  return lockText.replace(/\r\n/g, "\n").match(pattern)?.[1] ?? null;
}

export function artifactNameForWasm(fileName) {
  return basename(fileName).replace(/\.wasm$/, "");
}
