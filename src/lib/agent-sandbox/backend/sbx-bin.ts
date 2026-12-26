// Copied from javamark-agent-sandbox (web-ui/src/backend/sbx-bin.ts, commit 9f132cf), Copyright 2026 Mark Göricke.
// Licensed under the Apache License 2.0, see LICENSE and NOTICE.md in src/lib/agent-sandbox.
// Only this header was added.

import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

/**
 * Finds the sbx executable on macOS, Linux and Windows.
 *
 * A program started before `winget install Docker.sbx` keeps the old PATH, and on
 * Windows the file is `sbx.exe`. So `SBX_BIN` wins (the file or its folder), then
 * the known install folders, then PATH. If nothing is found, plain "sbx" is
 * returned and the error comes from the first call.
 */
export interface FindSbxOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  isExecutable?: (path: string) => boolean;
}

function defaultIsExecutable(windows: boolean) {
  return (p: string) => {
    try {
      if (!statSync(p).isFile()) return false;
      if (!windows) accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
}

/** Reads an environment variable; Windows spells PATH as "Path" and ignores case, a plain object does not. */
function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
}

export function sbxCandidates(opts: FindSbxOptions = {}): string[] {
  const windows = (opts.platform ?? process.platform) === "win32";
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  if (!windows) return ["/opt/homebrew/bin/sbx", "/usr/local/bin/sbx", posix.join(home, ".local", "bin", "sbx")];
  const out: string[] = [];
  const local = getEnv(env, "LOCALAPPDATA");
  const programFiles = getEnv(env, "ProgramFiles");
  if (local) out.push(win32.join(local, "DockerSandboxes", "bin", "sbx.exe")); // winget, per user
  if (programFiles) out.push(win32.join(programFiles, "DockerSandboxes", "bin", "sbx.exe")); // machine-wide MSI
  out.push(win32.join(home, "AppData", "Local", "DockerSandboxes", "bin", "sbx.exe"));
  return [...new Set(out)];
}

export function findSbx(opts: FindSbxOptions = {}): string {
  const windows = (opts.platform ?? process.platform) === "win32";
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const ok = opts.isExecutable ?? defaultIsExecutable(windows);
  const path = windows ? win32 : posix;
  // Only .exe: execFile runs without a shell, which .cmd/.bat wrappers would need.
  const names = windows ? ["sbx.exe"] : ["sbx"];

  const configured = getEnv(env, "SBX_BIN")?.trim().replace(/^"(.*)"$/, "$1");
  if (configured) {
    const expanded = configured === "~" ? home : /^~[\\/]/.test(configured) ? path.join(home, configured.slice(2)) : configured;
    if (ok(expanded)) return expanded;
    for (const n of names) if (ok(path.join(expanded, n))) return path.join(expanded, n);
    if (windows && ok(`${expanded}.exe`)) return `${expanded}.exe`;
    return expanded; // let the first call report the wrong path
  }

  for (const c of sbxCandidates({ platform: opts.platform, env, home })) if (ok(c)) return c;
  for (const dir of (getEnv(env, "PATH") ?? "").split(windows ? ";" : ":")) {
    const d = dir.trim().replace(/^"(.*)"$/, "$1");
    if (!d) continue;
    for (const n of names) if (ok(path.join(d, n))) return path.join(d, n);
  }
  return "sbx";
}

/** What to tell the user when sbx cannot be started. */
export function sbxMissingHint(bin: string, platform: NodeJS.Platform = process.platform): string {
  if (bin !== "sbx") return `sbx not found at "${bin}" (SBX_BIN). Fix the path or unset SBX_BIN.`;
  return platform === "win32"
    ? "sbx not found. Install it with: winget install Docker.sbx (then restart this UI), or set SBX_BIN to the path of sbx.exe"
    : "sbx is not installed (brew install --cask docker/tap/sbx), or set SBX_BIN to its path";
}
