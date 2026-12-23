import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CONTRACT_SPEC_SEMANTIC_HASH } from "../bindings/upto-session/dist/index.js";
import { computeSpecSemanticHash } from "./lib/spec-semantic-hash.mjs";
import { repoRoot } from "./lib/stellar-cli.mjs";

const spec = JSON.parse(readFileSync(join(repoRoot, "artifacts", "spec", "upto-session.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(repoRoot, "bindings", "upto-session", "package.json"), "utf8"));
const expected = computeSpecSemanticHash(spec);

assert.deepEqual(CONTRACT_SPEC_SEMANTIC_HASH, expected);
assert.deepEqual(pkg.lumenbazaar?.specSemanticHash, expected);
console.log(`verified binding semantic hash (${expected.algorithm}:${expected.digest})`);
