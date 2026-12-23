import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBindingDeclarations } from "./lib/binding-declarations.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const { modules, failures } = checkBindingDeclarations({ repoRoot });

if (failures.length > 0) {
  console.error(`Binding declaration strictness gate failed (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`Binding declaration strictness gate passed for ${modules.length} support modules.`);
