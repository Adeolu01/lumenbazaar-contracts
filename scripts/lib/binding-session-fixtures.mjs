import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const COVERED_UPTO_FUNCTIONS = [
  "audit_session_index_consistency",
  "get_buyer_session_count",
  "get_seller_session_counts",
  "get_session_batch",
  "get_session_state_counts",
  "get_sessions_by_commitment",
  "get_terminal_evidence",
  "preview_recover_expired_batch",
  "recover_expired_batch",
];

export const COVERED_UPTO_STRUCTS = [
  "BatchRecoveryResult",
  "BatchSessionResult",
  "BuyerSessionCount",
  "Session",
  "SessionIndexAuditResult",
  "SessionIndexMismatch",
  "SessionStateCounts",
  "TerminalEvidenceDigest",
];

export const COVERED_UPTO_UNIONS = [
  "AuditIndexCategory",
  "BatchRecoveryStatus",
  "BatchSessionStatus",
  "CommitmentKind",
  "SessionStatus",
  "TerminalEvidence",
];

export const COVERED_POLICY_CURSOR_FUNCTIONS = [
  "get_agent_policies",
  "get_allowed_sellers",
];

export const COVERED_POLICY_CURSOR_STRUCTS = [
  "PolicyPage",
  "SellerAllowlistPage",
];

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function normalizeText(text) {
  return text.replace(/\r\n/g, "\n");
}

function indexSpec(spec) {
  const functions = new Map();
  const structs = new Map();
  const unions = new Map();
  for (const entry of spec) {
    if (entry.function_v0) {
      functions.set(entry.function_v0.name, entry.function_v0);
    } else if (entry.udt_struct_v0) {
      structs.set(entry.udt_struct_v0.name, entry.udt_struct_v0);
    } else if (entry.udt_union_v0) {
      unions.set(entry.udt_union_v0.name, entry.udt_union_v0);
    }
  }
  return { functions, structs, unions };
}

function extractSchemaSubset(spec, { functions, structs, unions }) {
  const indexed = indexSpec(spec);
  const extractedFunctions = {};
  for (const name of functions) {
    const fn = indexed.functions.get(name);
    if (!fn) {
      throw new Error(`Contract spec is missing required function "${name}".`);
    }
    extractedFunctions[name] = {
      inputs: fn.inputs.map(({ name: paramName, type }) => ({ name: paramName, type })),
      outputs: fn.outputs,
    };
  }
  const extractedStructs = {};
  for (const name of structs) {
    const struct = indexed.structs.get(name);
    if (!struct) {
      throw new Error(`Contract spec is missing required struct "${name}".`);
    }
    extractedStructs[name] = {
      fields: struct.fields.map(({ name: fieldName, type }) => ({ name: fieldName, type })),
    };
  }
  const extractedUnions = {};
  for (const name of unions) {
    const union = indexed.unions.get(name);
    if (!union) {
      throw new Error(`Contract spec is missing required union "${name}".`);
    }
    extractedUnions[name] = {
      cases: union.cases.map((entry) => {
        if (entry.void_v0) {
          return { kind: "void", name: entry.void_v0.name };
        }
        if (entry.tuple_v0) {
          return { kind: "tuple", name: entry.tuple_v0.name, types: entry.tuple_v0.type };
        }
        throw new Error(`Unsupported union case format in "${name}".`);
      }),
    };
  }
  return {
    functions: extractedFunctions,
    structs: extractedStructs,
    unions: extractedUnions,
  };
}

/**
 * Extracts the canonical schema snapshot for session indexes, cursor pages,
 * aggregate counts, and terminal evidence from the committed specs.
 */
export function extractSessionIndexTerminalEvidenceSchemas(uptoSpecText, policySpecText) {
  const normalizedUpto = normalizeText(uptoSpecText);
  const normalizedPolicy = normalizeText(policySpecText);
  const uptoSpec = JSON.parse(normalizedUpto);
  const policySpec = JSON.parse(normalizedPolicy);

  return {
    sourceSpecSha256: sha256(normalizedUpto),
    policyCursorSpecSha256: sha256(normalizedPolicy),
    uptoSession: extractSchemaSubset(uptoSpec, {
      functions: COVERED_UPTO_FUNCTIONS,
      structs: COVERED_UPTO_STRUCTS,
      unions: COVERED_UPTO_UNIONS,
    }),
    policyCursorPages: extractSchemaSubset(policySpec, {
      functions: COVERED_POLICY_CURSOR_FUNCTIONS,
      structs: COVERED_POLICY_CURSOR_STRUCTS,
      unions: [],
    }),
  };
}

/**
 * Compares a frozen binding fixture against live contract specs and returns
 * focused, actionable drift descriptions (empty array means exact match).
 */
export function diffSessionIndexTerminalEvidenceFixtures(fixture, uptoSpecText, policySpecText) {
  const problems = [];
  const normalizedUpto = normalizeText(uptoSpecText);
  const normalizedPolicy = normalizeText(policySpecText);
  const liveUptoSha = sha256(normalizedUpto);
  const livePolicySha = sha256(normalizedPolicy);

  if (fixture.sourceSpecSha256 !== liveUptoSha) {
    problems.push(
      `upto-session spec SHA-256 drifted: fixture=${fixture.sourceSpecSha256} live=${liveUptoSha}`,
    );
  }
  if (fixture.policyCursorSpecSha256 !== livePolicySha) {
    problems.push(
      `policy-wallet-example spec SHA-256 drifted: fixture=${fixture.policyCursorSpecSha256} live=${livePolicySha}`,
    );
  }

  const uptoIndexed = indexSpec(JSON.parse(normalizedUpto));
  const policyIndexed = indexSpec(JSON.parse(normalizedPolicy));

  compareSection("upto-session", fixture.specSchemas?.uptoSession, uptoIndexed, problems);
  compareSection(
    "policy-wallet-example",
    fixture.specSchemas?.policyCursorPages,
    policyIndexed,
    problems,
  );

  // Verify every union variant in the live spec has at least one fixture case.
  checkUnionVariantCoverage(fixture, uptoIndexed, problems);

  return problems;
}

function compareSection(label, expectedSection, liveIndexed, problems) {
  if (!expectedSection) {
    problems.push(`${label}: fixture is missing specSchemas section`);
    return;
  }

  for (const [name, expectedFn] of Object.entries(expectedSection.functions ?? {})) {
    const liveFn = liveIndexed.functions.get(name);
    if (!liveFn) {
      problems.push(`${label} function "${name}" is missing from committed spec`);
      continue;
    }
    const liveNorm = {
      inputs: liveFn.inputs.map(({ name: paramName, type }) => ({ name: paramName, type })),
      outputs: liveFn.outputs,
    };
    if (JSON.stringify(liveNorm) !== JSON.stringify(expectedFn)) {
      problems.push(`${label} function "${name}" signature drifted from frozen fixture`);
    }
  }

  for (const [name, expectedStruct] of Object.entries(expectedSection.structs ?? {})) {
    const liveStruct = liveIndexed.structs.get(name);
    if (!liveStruct) {
      problems.push(`${label} struct "${name}" is missing from committed spec`);
      continue;
    }
    const liveNorm = {
      fields: liveStruct.fields.map(({ name: fieldName, type }) => ({ name: fieldName, type })),
    };
    if (JSON.stringify(liveNorm) !== JSON.stringify(expectedStruct)) {
      problems.push(`${label} struct "${name}" fields drifted from frozen fixture`);
    }
  }

  for (const [name, expectedUnion] of Object.entries(expectedSection.unions ?? {})) {
    const liveUnion = liveIndexed.unions.get(name);
    if (!liveUnion) {
      problems.push(`${label} union "${name}" is missing from committed spec`);
      continue;
    }
    const liveNorm = {
      cases: liveUnion.cases.map((entry) =>
        entry.void_v0
          ? { kind: "void", name: entry.void_v0.name }
          : { kind: "tuple", name: entry.tuple_v0.name, types: entry.tuple_v0.type },
      ),
    };
    if (JSON.stringify(liveNorm) !== JSON.stringify(expectedUnion)) {
      problems.push(`${label} union "${name}" variants drifted from frozen fixture`);
    }
  }
}

function unionCaseNames(union) {
  return union.cases.map((entry) => (entry.void_v0 ? entry.void_v0.name : entry.tuple_v0.name));
}

function checkUnionVariantCoverage(fixture, uptoIndexed, problems) {
  const vectors = fixture.fixtures ?? {};

  // 1. TerminalEvidence variants
  const liveTerminalEvidence = uptoIndexed.unions.get("TerminalEvidence");
  if (liveTerminalEvidence) {
    const covered = new Set((vectors.terminalEvidence ?? []).map((item) => item.response.tag));
    for (const variant of unionCaseNames(liveTerminalEvidence)) {
      if (!covered.has(variant)) {
        problems.push(`TerminalEvidence variant "${variant}" has no frozen fixture`);
      }
    }
  }

  // 2. SessionStatus variants across sessions & terminal evidence
  const liveSessionStatus = uptoIndexed.unions.get("SessionStatus");
  if (liveSessionStatus) {
    const covered = new Set();
    for (const item of vectors.terminalEvidence ?? []) {
      if (item.response.tag === "Terminal") {
        covered.add(item.response.value.status);
      }
    }
    for (const batch of vectors.sessionBatches ?? []) {
      for (const entry of batch.response) {
        if (entry.status.tag === "Found") {
          covered.add(entry.status.session.status);
        }
      }
    }
    for (const variant of unionCaseNames(liveSessionStatus)) {
      if (!covered.has(variant)) {
        problems.push(`SessionStatus variant "${variant}" has no frozen fixture`);
      }
    }
  }

  // 3. CommitmentKind variants
  const liveCommitmentKind = uptoIndexed.unions.get("CommitmentKind");
  if (liveCommitmentKind) {
    const covered = new Set((vectors.commitmentIndexLookups ?? []).map((item) => item.request.kind));
    for (const variant of unionCaseNames(liveCommitmentKind)) {
      if (!covered.has(variant)) {
        problems.push(`CommitmentKind variant "${variant}" has no frozen fixture`);
      }
    }
  }

  // 4. BatchSessionStatus variants
  const liveBatchSessionStatus = uptoIndexed.unions.get("BatchSessionStatus");
  if (liveBatchSessionStatus) {
    const covered = new Set();
    for (const batch of vectors.sessionBatches ?? []) {
      for (const entry of batch.response) {
        covered.add(entry.status.tag);
      }
    }
    for (const variant of unionCaseNames(liveBatchSessionStatus)) {
      if (!covered.has(variant)) {
        problems.push(`BatchSessionStatus variant "${variant}" has no frozen fixture`);
      }
    }
  }

  // 5. BatchRecoveryStatus variants
  const liveBatchRecoveryStatus = uptoIndexed.unions.get("BatchRecoveryStatus");
  if (liveBatchRecoveryStatus) {
    const covered = new Set();
    for (const batch of vectors.batchRecoveryPages ?? []) {
      for (const entry of batch.response) {
        covered.add(entry.status);
      }
    }
    for (const variant of unionCaseNames(liveBatchRecoveryStatus)) {
      if (!covered.has(variant)) {
        problems.push(`BatchRecoveryStatus variant "${variant}" has no frozen fixture`);
      }
    }
  }

  // 6. AuditIndexCategory variants
  const liveAuditCategory = uptoIndexed.unions.get("AuditIndexCategory");
  if (liveAuditCategory) {
    const covered = new Set();
    for (const audit of vectors.indexConsistencyAudits ?? []) {
      for (const mismatch of audit.response.mismatches) {
        covered.add(mismatch.category);
      }
    }
    for (const variant of unionCaseNames(liveAuditCategory)) {
      if (!covered.has(variant)) {
        problems.push(`AuditIndexCategory variant "${variant}" has no frozen fixture`);
      }
    }
  }
}

/**
 * Throws a focused error if the frozen session-index / terminal-evidence
 * fixture has drifted from the committed contract specs.
 */
export function assertSessionIndexTerminalEvidenceFixturesMatchSpec(
  fixturePath,
  uptoSpecPath,
  policySpecPath,
) {
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
  const uptoSpecText = readFileSync(uptoSpecPath, "utf8");
  const policySpecText = readFileSync(policySpecPath, "utf8");
  const problems = diffSessionIndexTerminalEvidenceFixtures(fixture, uptoSpecText, policySpecText);
  if (problems.length > 0) {
    throw new Error(
      `Session index / terminal evidence binding fixture drifted from committed spec (${fixturePath}):\n  ${problems.join("\n  ")}`,
    );
  }
}
