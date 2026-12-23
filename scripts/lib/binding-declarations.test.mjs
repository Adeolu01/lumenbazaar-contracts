import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkBindingDeclarations,
  findLooseDeclarations,
  maskCommentsAndStrings,
  missingReexports,
  parseTscDiagnostics,
  supportModuleDiagnostics,
  supportModules,
} from "./binding-declarations.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("flags loose any in declaration positions", () => {
  for (const line of [
    "export declare function f(value: any): void;",
    "export declare function f(): any;",
    "export declare const xs: any[];",
    "export declare const m: Map<string, any>;",
    "export type T = string | any;",
  ]) {
    assert.equal(findLooseDeclarations(line, "x.d.ts").length, 1, line);
  }
});

test("ignores any in comments, strings and longer identifiers", () => {
  const source = [
    "/** Accepts any value, really any. */",
    "// any other comment",
    'export declare const label: "any";',
    "export declare const company: string;",
    "export declare function many(items: string[]): void;",
    "export declare const obj: { anything: number };",
  ].join("\n");
  assert.deepEqual(findLooseDeclarations(source, "x.d.ts"), []);
});

test("masking keeps line numbers stable", () => {
  const masked = maskCommentsAndStrings('/* a\nb */ const x = "q";\nconst y = 1; // c');
  assert.equal(masked.split("\n").length, 3);
});

test("reports the line and file of each loose declaration", () => {
  const findings = findLooseDeclarations("export declare const ok: string;\nexport declare const bad: any;\n", "dist/a.d.ts");
  assert.equal(findings.length, 1);
  assert.match(findings[0], /^dist\/a\.d\.ts:2: loose `any`/);
});

test("parses tsc diagnostics and keeps only support modules", () => {
  const output = [
    "src/eventResume.ts(14,10): error TS7006: Parameter 'x' implicitly has an 'any' type.",
    "src/index.ts(100,3): error TS7006: Parameter 'y' implicitly has an 'any' type.",
    "unrelated line",
  ].join("\n");
  const diagnostics = parseTscDiagnostics(output);
  assert.equal(diagnostics.length, 2);
  const owned = supportModuleDiagnostics(diagnostics, ["eventResume", "sha256"]);
  assert.deepEqual(owned.map((entry) => `${entry.file}:${entry.line}`), ["src/eventResume.ts:14"]);
});

test("detects support modules missing from the index declaration", () => {
  const index = 'export * from "./sha256.js";\nexport * from "./eventResume.js";\n';
  assert.deepEqual(missingReexports(index, ["eventResume", "rpcErrors", "sha256"]), ["rpcErrors"]);
});

test("support modules are exactly the template files and include the new helpers", () => {
  const modules = supportModules(repoRoot);
  for (const name of ["sha256", "eventResume", "rpcErrors", "authorizationSerialization"]) {
    assert.ok(modules.includes(name), name);
  }
});

function fakePackage(files) {
  const dir = mkdtempSync(join(tmpdir(), "binding-decl-"));
  mkdirSync(join(dir, "scripts", "templates"), { recursive: true });
  mkdirSync(join(dir, "bindings", "upto-session", "dist"), { recursive: true });
  writeFileSync(join(dir, "scripts", "templates", "alpha.ts"), "export {};\n");
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, "bindings", "upto-session", "dist", name), content);
  }
  return dir;
}

test("gate passes for clean strict output and complete re-exports", () => {
  const dir = fakePackage({
    "alpha.d.ts": "export declare const a: string;\n",
    "index.d.ts": 'export * from "./alpha.js";\n',
  });
  try {
    const result = checkBindingDeclarations({ repoRoot: dir, runTsc: () => ({ status: 0, output: "" }) });
    assert.deepEqual(result.failures, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gate fails on strict errors, loose any, missing declarations and missing re-exports", () => {
  const dir = fakePackage({
    "alpha.d.ts": "export declare const a: any;\n",
    "index.d.ts": "export {};\n",
  });
  try {
    const result = checkBindingDeclarations({
      repoRoot: dir,
      runTsc: () => ({ status: 2, output: "src/alpha.ts(3,1): error TS7006: implicit any\n" }),
    });
    const text = result.failures.join("\n");
    assert.match(text, /src\/alpha\.ts:3: strict TS7006/);
    assert.match(text, /dist\/alpha\.d\.ts:1: loose `any`/);
    assert.match(text, /does not re-export "\.\/alpha\.js"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gate fails when the build output is missing", () => {
  const dir = fakePackage({});
  try {
    const result = checkBindingDeclarations({ repoRoot: dir, runTsc: () => ({ status: 0, output: "" }) });
    assert.match(result.failures.join("\n"), /dist\/alpha\.d\.ts is missing/);
    assert.match(result.failures.join("\n"), /dist\/index\.d\.ts is missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gate surfaces a tsc crash that produced no diagnostics", () => {
  const dir = fakePackage({
    "alpha.d.ts": "export declare const a: string;\n",
    "index.d.ts": 'export * from "./alpha.js";\n',
  });
  try {
    const result = checkBindingDeclarations({ repoRoot: dir, runTsc: () => ({ status: 1, output: "boom" }) });
    assert.match(result.failures.join("\n"), /tsc did not run cleanly: boom/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
