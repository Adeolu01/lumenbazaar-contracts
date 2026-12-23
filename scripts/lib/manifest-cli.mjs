// Shared argument and file handling for the read-only manifest checks. Error
// messages never echo file contents or absolute paths.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { repoRoot } from "./stellar-cli.mjs";

export function parseOptions(argv, { values = [], flags = [] }) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (flags.includes(name)) {
      options[name] = true;
    } else if (values.includes(name)) {
      const value = argv[(index += 1)];
      if (value === undefined || value.startsWith("--")) throw new Error(`${name} requires a value`);
      options[name] = value;
    } else {
      throw new Error(`Unknown option; expected one of: ${[...values, ...flags].join(", ")}`);
    }
  }
  return options;
}

export function manifestPathFrom(option) {
  const selected = option ?? process.env.LUMENBAZAAR_DEPLOYMENT_MANIFEST;
  return selected ? resolve(repoRoot, selected) : join(repoRoot, "deployments", "testnet.json");
}

export function readJsonFile(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`Cannot read ${basename(path)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Malformed JSON in ${basename(path)}`);
  }
}

export function readReceiptDirectory(directory) {
  const receipts = new Map();
  if (!existsSync(directory)) return receipts;
  for (const name of readdirSync(directory).filter((entry) => entry.endsWith(".json")).sort()) {
    const receipt = readJsonFile(join(directory, name));
    if (`${receipt?.transactionHash}.json` !== name) {
      throw new Error(`Receipt file ${name} does not match its transaction hash`);
    }
    receipts.set(receipt.transactionHash, receipt);
  }
  return receipts;
}
