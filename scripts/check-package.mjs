#!/usr/bin/env node
/**
 * Tests the npm package the way a user gets it: packs it, installs the tarball into an
 * empty folder, starts the installed command and waits until the dashboard answers.
 * Catches files that are missing from "files" in package.json. Publishes nothing.
 *
 *   node scripts/check-package.mjs [port]
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = process.argv[2] ?? "3799";
const { name, version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const tmp = mkdtempSync(path.join(os.tmpdir(), "package-check-"));
const app = path.join(tmp, "install");
const url = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server;
try {
  mkdirSync(app);
  mkdirSync(path.join(tmp, "projects"));
  const [pack] = Object.values(JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", tmp], { cwd: root, encoding: "utf8" })));
  console.log(`${pack.filename}: ${pack.files.length} files, ${Math.round(pack.size / 1024)} KB packed`);
  writeFileSync(path.join(app, "package.json"), "{}");
  execFileSync("npm", ["install", "--no-audit", "--no-fund", path.join(tmp, pack.filename)], { cwd: app, stdio: "inherit" });

  server = spawn(process.execPath, [path.join(app, "node_modules", name, "bin", "cli.mjs"), "--no-open", "--port", port, "--no-codex", "--no-opencode"], {
    cwd: app,
    env: { ...process.env, AGENT_DASHBOARD_HOME: path.join(tmp, "home"), CLAUDE_PROJECTS_DIR: path.join(tmp, "projects") },
    stdio: "inherit",
  });
  let health;
  for (let i = 0; i < 300 && !health && server.exitCode === null; i++) {
    await sleep(1000);
    health = await fetch(`${url}/api/health`).then((r) => r.json()).catch(() => undefined);
  }
  if (health?.version !== version) throw new Error(`Expected version ${version} at ${url}, got ${JSON.stringify(health)}`);
  const page = await fetch(url);
  if (!page.ok) throw new Error(`The start page answered ${page.status}`);
  console.log(`✓ ${name}@${version} installs, builds and starts.`);
} finally {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((r) => server.once("exit", r));
  }
  rmSync(tmp, { recursive: true, force: true });
}
