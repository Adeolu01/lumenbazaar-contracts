// Test helper: a throwaway consumer project that depends on the built binding.
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const bindingRoot = fileURLToPath(new URL("../../bindings/upto-session/", import.meta.url));

export function createBindingConsumer() {
  if (!existsSync(join(bindingRoot, "dist", "cjs", "index.js"))) {
    throw new Error("Build the binding first: npm --prefix bindings/upto-session ci && npm --prefix bindings/upto-session run build");
  }
  const root = mkdtempSync(join(tmpdir(), "binding-consumer-"));
  const link = join(root, "node_modules", "upto-session");
  mkdirSync(join(root, "node_modules"));
  symlinkSync(bindingRoot, link, "junction");
  writeFileSync(join(root, "load.mjs"), "export const load = (specifier) => import(specifier);\n");
  return {
    root,
    cleanup() {
      // Remove the link itself first so cleanup can never recurse into the package.
      unlinkSync(link);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
