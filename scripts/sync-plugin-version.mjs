#!/usr/bin/env node
/**
 * Keeps the plugin manifests on the package version, so the plugin and the dashboard
 * are released together:
 *   plugin/.claude-plugin/plugin.json        → version
 *   .claude-plugin/marketplace.json          → plugins[].version
 *
 *   node scripts/sync-plugin-version.mjs          write package.json's version into both
 *   node scripts/sync-plugin-version.mjs --check  exit 1 if they differ (CI)
 *
 * `npm version <x>` runs it automatically (the "version" script in package.json).
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));
const save = (rel, json) => writeFileSync(path.join(root, rel), `${JSON.stringify(json, null, 2)}\n`);

const version = read("package.json").version;
const plugin = read("plugin/.claude-plugin/plugin.json");
const market = read(".claude-plugin/marketplace.json");
const entry = market.plugins.find((p) => p.name === plugin.name);

const found = { "plugin/.claude-plugin/plugin.json": plugin.version, ".claude-plugin/marketplace.json": entry?.version };
const wrong = Object.entries(found).filter(([, v]) => v !== version);

if (process.argv.includes("--check")) {
  for (const [file, v] of wrong) console.error(`${file}: version ${v ?? "(missing)"}, package.json: ${version}`);
  if (wrong.length) {
    console.error("Run: node scripts/sync-plugin-version.mjs");
    process.exit(1);
  }
  console.log(`Plugin manifests match package.json (${version}).`);
} else {
  plugin.version = version;
  if (entry) entry.version = version;
  save("plugin/.claude-plugin/plugin.json", plugin);
  save(".claude-plugin/marketplace.json", market);
  console.log(wrong.length ? `Plugin manifests set to ${version}.` : `Plugin manifests already at ${version}.`);
}
