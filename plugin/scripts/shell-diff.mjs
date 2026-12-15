/**
 * Diffs for files that a Bash tool call changes, taken from git.
 *
 * Claude Code keeps no diff for shell commands (`sed -i`, `mv`, redirects, scripts).
 * Around each Bash call the hook therefore takes a small git snapshot:
 *
 * - PreToolUse:  `git status` of the repository that contains the session's cwd, plus a
 *                hash and a copy of every file that is already dirty (it is the only
 *                way to know what such a file looked like before the command).
 * - PostToolUse: `git status` again; every file whose state or hash changed gets a
 *                unified diff (hunks only), which is sent with the hook payload.
 *
 * Only git-visible files are covered: ignored files and files outside the repository
 * are not. Everything is capped (files, bytes, time) and every failure just means
 * "no diff": the hook never blocks or fails the agent. Plain JavaScript, no dependencies.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Dirty files above this count: no snapshot (a huge generated tree is not worth it). */
const MAX_STATUS_ENTRIES = 2000;
/** Dirty files larger than this are not copied, so their diff is left out. */
const MAX_COPY_BYTES = 512 * 1024;
const MAX_COPY_TOTAL = 8 * 1024 * 1024;
/** Larger files are compared by size and mtime instead of content. */
const MAX_HASH_BYTES = 16 * 1024 * 1024;
/** Changed files reported per command. */
const MAX_FILES = 50;
const GIT_TIMEOUT_MS = 1500;
/** Time budget for the diffs of one command (the hook itself has 5 s). */
const DIFF_BUDGET_MS = 2500;
/** Snapshots older than this belong to calls that never finished. */
const STALE_MS = 60 * 60 * 1000;

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function shellDiffsEnabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(env.AGENT_DASHBOARD_SHELL_DIFFS ?? "");
}

/** Longest diff kept per file, in characters (AGENT_DASHBOARD_SHELL_DIFF_KB, default 32). */
export function maxDiffChars(env = process.env) {
  return num(env.AGENT_DASHBOARD_SHELL_DIFF_KB, 32) * 1024;
}

export function snapshotDir(env = process.env) {
  return env.AGENT_DASHBOARD_SNAPSHOT_DIR ?? path.join(os.tmpdir(), "javamark-agent-dashboard-shell");
}

function git(cwd, args, input) {
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
    cwd,
    input,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });
  if (r.error || r.signal) return undefined;
  return { code: r.status, out: r.stdout ?? "" };
}

function repoRoot(cwd) {
  if (!cwd || !existsSync(cwd)) return undefined;
  const r = git(cwd, ["rev-parse", "--show-toplevel"]);
  return r?.code === 0 ? r.out.trim() || undefined : undefined;
}

/** `git status` as path → XY, or undefined when it failed or is too large. */
function status(root) {
  const r = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules"]);
  if (r?.code !== 0) return undefined;
  const map = new Map();
  for (const entry of r.out.split("\0")) {
    if (entry.length < 4) continue;
    map.set(entry.slice(3), entry.slice(0, 2));
    if (map.size > MAX_STATUS_ENTRIES) return undefined;
  }
  return map;
}

function isFile(p) {
  try {
    return lstatSync(p).isFile();
  } catch {
    return false;
  }
}

/** Content hash of a working-tree file ("-" when it does not exist). */
function hashFile(file) {
  if (!isFile(file)) return "-";
  try {
    const { size, mtimeMs } = statSync(file);
    if (size > MAX_HASH_BYTES) return `size:${size}:${mtimeMs}`;
    return createHash("sha1").update(readFileSync(file)).digest("hex");
  } catch {
    return "?";
  }
}

const safe = (s) => String(s).replace(/[^\w.-]/g, "_").slice(0, 120);
export const snapshotPath = (sessionId, toolUseId, env = process.env) =>
  path.join(snapshotDir(env), `${safe(sessionId)}--${safe(toolUseId)}`);

function cleanStale(dir) {
  try {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      try {
        if (Date.now() - statSync(p).mtimeMs > STALE_MS) rmSync(p, { recursive: true, force: true });
      } catch {
        /* raced with another hook */
      }
    }
  } catch {
    /* no snapshot dir yet */
  }
}

/** PreToolUse: remembers the repository state before a Bash command runs. */
export function takeSnapshot({ session_id, tool_use_id, cwd }, env = process.env) {
  if (!session_id || !tool_use_id) return false;
  const root = repoRoot(cwd);
  if (!root) return false;
  const before = status(root);
  if (!before) return false;

  const base = snapshotDir(env);
  cleanStale(base);
  const dir = snapshotPath(session_id, tool_use_id, env);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const files = {};
  let copied = 0;
  let n = 0;
  for (const [rel, xy] of before) {
    const abs = path.join(root, rel);
    const entry = { xy, hash: hashFile(abs) };
    if (entry.hash !== "-" && entry.hash !== "?") {
      const size = statSync(abs).size;
      if (size <= MAX_COPY_BYTES && copied + size <= MAX_COPY_TOTAL) {
        entry.copy = `f${n++}`;
        copyFileSync(abs, path.join(dir, entry.copy));
        copied += size;
      }
    }
    files[rel] = entry;
  }
  writeFileSync(path.join(dir, "snapshot.json"), JSON.stringify({ root, files }), { mode: 0o600 });
  return true;
}

/** Keeps only the hunks of a git diff and counts its lines. */
export function hunksOf(raw, limit) {
  const lines = raw.split("\n");
  const start = lines.findIndex((l) => l.startsWith("@@") || l.startsWith("Binary files"));
  if (start < 0) return undefined;
  if (lines[start].startsWith("Binary files")) return { diff: "Binary file changed", added: 0, removed: 0 };
  let added = 0;
  let removed = 0;
  const body = lines.slice(start);
  while (body.length && body.at(-1) === "") body.pop();
  for (const l of body) {
    if (l.startsWith("+")) added++;
    else if (l.startsWith("-")) removed++;
  }
  let diff = body.join("\n");
  let truncated = false;
  if (diff.length > limit) {
    diff = `${diff.slice(0, limit)}\n… (diff truncated)`;
    truncated = true;
  }
  return { diff, added, removed, truncated };
}

function noIndexDiff(root, a, b) {
  const r = git(root, ["diff", "--no-index", "--no-color", "--no-ext-diff", "--", a, b]);
  return r && (r.code === 0 || r.code === 1) ? r.out : undefined;
}

/**
 * PostToolUse: the files the command changed, each with a diff when it could be made.
 * Returns undefined when there was no snapshot (not a git repository, or disabled).
 */
export function collectChanges({ session_id, tool_use_id }, env = process.env) {
  if (!session_id || !tool_use_id) return undefined;
  const dir = snapshotPath(session_id, tool_use_id, env);
  let snap;
  try {
    snap = JSON.parse(readFileSync(path.join(dir, "snapshot.json"), "utf8"));
  } catch {
    return undefined;
  }
  try {
    const { root, files: before } = snap;
    const after = status(root);
    if (!after) return undefined;
    const limit = maxDiffChars(env);
    const deadline = Date.now() + DIFF_BUDGET_MS;
    const changes = [];

    for (const rel of new Set([...Object.keys(before), ...after.keys()])) {
      if (changes.length >= MAX_FILES) break;
      const abs = path.join(root, rel);
      const was = before[rel];
      const nowXy = after.get(rel);
      const nowHash = hashFile(abs);
      // Dirty before and after, same content: untouched by this command.
      if (was && nowXy !== undefined && was.hash === nowHash) continue;
      if (was && nowXy === undefined && was.hash === "-" && nowHash === "-") continue;

      // What the file was before: a saved copy, its HEAD version (clean), or nothing (new).
      const existedBefore = was ? was.hash !== "-" : nowXy !== "??" && !nowXy?.includes("A");
      const exists = nowHash !== "-";
      if (!existedBefore && !exists) continue;
      const operation = !existedBefore ? "create" : exists ? "edit" : "delete";
      const change = { path: abs, operation };

      if (Date.now() < deadline) {
        let raw;
        if (!was) {
          raw = existedBefore
            ? git(root, ["diff", "--no-color", "--no-ext-diff", "HEAD", "--", rel])?.out
            : noIndexDiff(root, "/dev/null", abs);
        } else if (was.copy || was.hash === "-") {
          raw = noIndexDiff(root, was.copy ? path.join(dir, was.copy) : "/dev/null", exists ? abs : "/dev/null");
        }
        const h = raw === undefined ? undefined : hunksOf(raw, limit);
        if (h) {
          change.diff = h.diff;
          change.linesAdded = h.added;
          change.linesRemoved = h.removed;
          if (h.truncated) change.truncated = true;
        }
      }
      changes.push(change);
    }
    return changes;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
