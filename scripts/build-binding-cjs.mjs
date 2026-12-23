// Emits the CommonJS half of the binding export matrix into dist/cjs from the
// same sources tsc compiled to ESM. Run after tsc (it reuses its declarations).
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
  process.argv[2] || "bindings/upto-session",
);
const ts = createRequire(join(packageRoot, "package.json"))("typescript");
const sourceDir = join(packageRoot, "src");
const distDir = join(packageRoot, "dist");
const outputDir = join(distDir, "cjs");

rmSync(outputDir, { recursive: true, force: true });
mkdirSync(outputDir, { recursive: true });

const sources = readdirSync(sourceDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
  .map((entry) => entry.name.slice(0, -".ts".length))
  .sort();

for (const name of sources) {
  const { outputText } = ts.transpileModule(readFileSync(join(sourceDir, `${name}.ts`), "utf8"), {
    fileName: `${name}.ts`,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  writeFileSync(join(outputDir, `${name}.js`), outputText, "utf8");
  copyFileSync(join(distDir, `${name}.d.ts`), join(outputDir, `${name}.d.ts`));
}

// The package is "type": "module"; this scopes dist/cjs back to CommonJS.
writeFileSync(join(outputDir, "package.json"), `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`);
