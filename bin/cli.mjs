#!/usr/bin/env node
/**
 * javamark-agent-dashboard CLI
 *
 *   npx javamark-agent-dashboard [--port 3737] [--no-open]
 *
 * Builds the dashboard on first run (if needed), starts it on 127.0.0.1 and opens
 * the browser. Live hook events are stored in ~/.javamark-agent-dashboard/.
 */
import { sandboxMirror } from "./sandboxes.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
  console.log(`javamark-agent-dashboard: see what your coding agent is doing

Usage: javamark-agent-dashboard [options]

  --port <n>     Port to listen on (default 3737, or $PORT)
  --no-open      Do not open the browser
  --rebuild      Rebuild the app before starting
  --auto-sandboxes     Follow all running Claude sandboxes, including new ones
  --sandbox <name>     Include a running Claude sandbox (repeatable)
  --projects <dir>     Transcript folder (default ~/.claude/projects)
  --codex-dir <dir>    Codex sessions folder (default $CODEX_HOME/sessions or ~/.codex/sessions)
  --no-codex           Don't read Codex sessions
  --opencode-dir <dir> OpenCode data folder (default ~/.local/share/opencode)
  --no-opencode        Don't read OpenCode sessions
  --max-line-mb <n>    Skip transcript lines above n MB (default 8)
  --max-text-kb <n>    Keep at most n KB of text per output/message (default 32)
  --cache-mb <n>       Memory for parsed sessions (default 256)
  --page-size <n>      Sessions per page in the sidebar (default 100)
  --no-mask-secrets    Show secrets (API keys, tokens, passwords) unmasked
  --project <path|name>  Show only this project's sessions (".": the current folder;
                       switch in the sidebar any time)
  -h, --help     Show this help

Data: ~/.javamark-agent-dashboard (override with AGENT_DASHBOARD_HOME)
Transcripts: ~/.claude/projects (override with CLAUDE_PROJECTS_DIR)
Codex: ~/.codex/sessions (override with CODEX_SESSIONS_DIR)
OpenCode: ~/.local/share/opencode/opencode*.db (override with OPENCODE_DATA_DIR)`);
  process.exit(0);
}

const portArg = args.indexOf("--port");
const port = Number(portArg >= 0 ? args[portArg + 1] : process.env.PORT ?? 3737);
const host = "127.0.0.1";
const url = `http://${host}:${port}`;
const home = process.env.AGENT_DASHBOARD_HOME ?? path.join(os.homedir(), ".javamark-agent-dashboard");
mkdirSync(home, { recursive: true });

const nextBin = require.resolve("next/dist/bin/next");
const env = { ...process.env, AGENT_DASHBOARD_HOME: home, NEXT_TELEMETRY_DISABLED: "1" };
// Flags that map onto env vars read by the server (see src/lib/limits.ts).
for (const [flag, name] of [
  ["--projects", "CLAUDE_PROJECTS_DIR"],
  ["--codex-dir", "CODEX_SESSIONS_DIR"],
  ["--opencode-dir", "OPENCODE_DATA_DIR"],
  ["--max-line-mb", "AGENT_DASHBOARD_MAX_LINE_MB"],
  ["--max-text-kb", "AGENT_DASHBOARD_MAX_TEXT_KB"],
  ["--cache-mb", "AGENT_DASHBOARD_CACHE_MB"],
  ["--page-size", "AGENT_DASHBOARD_PAGE_SIZE"],
]) {
  const i = args.indexOf(flag);
  if (i >= 0 && args[i + 1]) env[name] = flag.endsWith("dir") || flag === "--projects" ? path.resolve(args[i + 1]) : args[i + 1];
}
if (args.includes("--no-codex")) env.AGENT_DASHBOARD_CODEX = "0";
if (args.includes("--no-opencode")) env.AGENT_DASHBOARD_OPENCODE = "0";
if (args.includes("--no-mask-secrets")) env.AGENT_DASHBOARD_MASK_SECRETS = "0";

// --project: a path (".", "../x", "/abs") becomes absolute, a bare name stays a name.
const projectArg = args.indexOf("--project");
const projectValue = projectArg >= 0 ? args[projectArg + 1] : process.env.AGENT_DASHBOARD_PROJECT;
const project =
  projectValue && (projectValue.startsWith(".") || /[\\/]/.test(projectValue) || path.isAbsolute(projectValue))
    ? path.resolve(projectValue)
    : projectValue || undefined;
if (project) env.AGENT_DASHBOARD_PROJECT = project;
const openUrl = project ? `${url}/?${new URLSearchParams({ project })}` : url;

/** Files the app is built from; their hash decides whether a build is current. */
const APP_FILES = ["src", "public", "package.json", "next.config.ts", "tsconfig.json", "next-env.d.ts"];

function hashSources(dir) {
  const h = createHash("sha256");
  const walk = (rel) => {
    const abs = path.join(dir, rel);
    if (!existsSync(abs)) return;
    if (statSync(abs).isDirectory()) {
      for (const name of readdirSync(abs).sort()) walk(path.join(rel, name));
    } else {
      h.update(rel.split(path.sep).join("/")).update("\0").update(readFileSync(abs)).update("\0");
    }
  };
  APP_FILES.forEach(walk);
  return h.digest("hex").slice(0, 12);
}

/** Git commit of this copy: from npx's lock file (github: installs) or the local checkout. */
function gitCommit() {
  try {
    const lock = JSON.parse(readFileSync(path.join(root, "..", "..", "package-lock.json"), "utf8"));
    const resolved = lock.packages?.["node_modules/javamark-agent-dashboard"]?.resolved ?? "";
    const m = /#([0-9a-f]{7,40})$/.exec(resolved);
    if (m) return m[1].slice(0, 7);
  } catch {
    // not installed by npx
  }
  // Installed from npm: git would report whatever repository the install folder sits in.
  if (!existsSync(path.join(root, ".git"))) return undefined;
  const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const sourceHash = hashSources(root);
const commit = gitCommit();
const buildLabel = `v${version}${commit ? ` · ${commit}` : ""} · build ${sourceHash.slice(0, 7)}`;
env.AGENT_DASHBOARD_VERSION = version;
env.AGENT_DASHBOARD_BUILD = sourceHash;
if (commit) env.AGENT_DASHBOARD_COMMIT = commit;

function openBrowser(target) {
  if (args.includes("--no-open")) return;
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const cmdArgs = process.platform === "win32" ? ["/c", "start", "", target] : [target];
  spawn(cmd, cmdArgs, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

/** The health answer of a dashboard on our port, if one is running. */
async function running() {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) });
    const body = await res.json();
    return body?.app === "javamark-agent-dashboard" ? body : undefined;
  } catch {
    return undefined;
  }
}

async function waitForServer(timeoutMs = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if ((await running())?.build === sourceHash) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

const sandboxes = args.flatMap((arg, i) => arg === "--sandbox" ? [args[i + 1] ?? ""] : []);
const auto = args.includes("--auto-sandboxes");
if (auto && sandboxes.length) throw new Error("Choose either --sandbox or --auto-sandboxes");
const current = await running();
if (current) {
  if (!auto && !sandboxes.length && current.build === sourceHash) {
    console.log(`▸ Dashboard ${buildLabel} already running at ${url}`);
    console.warn("Reusing the running dashboard's settings. Restart it or use another --port to apply startup options such as --no-codex.");
    openBrowser(openUrl);
    process.exit(0);
  }
  const old = current.version ? `v${current.version}${current.commit ? ` · ${current.commit}` : ""}` : "an older version";
  console.error(
    `✖ ${old} of the dashboard is still running at ${url}.\n` +
      `  Stop it first (Ctrl+C in its terminal, or: kill $(lsof -ti tcp:${port} -sTCP:LISTEN)), then run this again.\n` +
      `  Or start ${buildLabel} next to it: --port ${port + 1}`,
  );
  process.exit(1);
}
console.log(`▸ javamark agent dashboard ${buildLabel}`);

/**
 * Next.js can't build an app that lives inside node_modules (where npx installs
 * packages). In that case the app sources are copied to the data folder, linked to
 * the installed dependencies, and built there.
 */
function appDirectory() {
  const parent = path.dirname(root);
  if (path.basename(parent) !== "node_modules") return root;
  // One folder per source hash: a new download never reuses an old build.
  const appsDir = path.join(home, "app");
  const dir = path.join(appsDir, `${version}-${sourceHash}`);
  if (args.includes("--rebuild") || !existsSync(path.join(dir, ".next", "BUILD_ID"))) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const f of APP_FILES) {
      if (existsSync(path.join(root, f))) cpSync(path.join(root, f), path.join(dir, f), { recursive: true });
    }
    symlinkSync(parent, path.join(dir, "node_modules"), "junction");
  }
  // Older builds are useless now (and big): remove them.
  for (const name of existsSync(appsDir) ? readdirSync(appsDir) : []) {
    if (name !== path.basename(dir)) rmSync(path.join(appsDir, name), { recursive: true, force: true });
  }
  // Turbopack only resolves files below its root: use the common ancestor.
  const a = dir.split(path.sep);
  const b = parent.split(path.sep);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  env.AGENT_DASHBOARD_TURBO_ROOT = a.slice(0, i).join(path.sep) || path.sep;
  return dir;
}
const appDir = appDirectory();

// The stamp records which sources a build came from (also for builds inside a git checkout).
const stamp = path.join(appDir, ".next", "javamark-build.txt");
const stale = !existsSync(path.join(appDir, ".next", "BUILD_ID")) || !existsSync(stamp) || readFileSync(stamp, "utf8") !== sourceHash;
if (args.includes("--rebuild") || stale) {
  console.log("▸ Building the dashboard (once per version, ~30 s)…");
  const r = spawnSync(process.execPath, [nextBin, "build"], { cwd: appDir, env, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
  writeFileSync(stamp, sourceHash);
}

console.log(`▸ Starting on ${url}`);
if (auto || sandboxes.length) {
  const mirror = sandboxMirror(sandboxes, undefined, auto);
  process.on("exit", mirror.close);
  env.AGENT_DASHBOARD_SBX_MANIFEST = mirror.manifest;
  async function poll() {
    await mirror.refresh();
    setTimeout(poll, 3000).unref();
  }
  void poll();
}
const server = spawn(process.execPath, [nextBin, "start", "-H", host, "-p", String(port)], {
  cwd: appDir,
  env,
  stdio: ["ignore", "inherit", "inherit"],
});
server.on("exit", (code) => process.exit(code ?? 0));
// SIGHUP: the terminal window was closed. Exiting through the server runs the cleanup above.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => server.kill(sig));

if (await waitForServer()) {
  console.log(`\n  ✦ javamark agent dashboard: ${url}${project ? `\n  Project filter: ${project} (change it in the sidebar)` : ""}\n  Live events: install the Claude Code plugin (see README) or keep it transcript-only.\n  Ctrl+C to stop.\n`);
  openBrowser(openUrl);
} else {
  console.error(`Server did not come up on ${url}. Is the port in use? Try --port <n>.`);
}
