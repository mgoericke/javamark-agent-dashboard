import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { collectChanges, hunksOf, takeSnapshot } from "../plugin/scripts/shell-diff.mjs";
import { hookPayloadToEvent, preferGitShellChanges, shellChangeEvents } from "@/lib/live/hooks";
import { fileChangesFromHooks } from "@/lib/claude/parser";
import type { FileChangeEvent, SessionEvent } from "@/lib/schema";

interface Change {
  path: string;
  operation: string;
  diff?: string;
  linesAdded?: number;
  linesRemoved?: number;
}

let repo: string;
let snaps: string;
const env = () => ({ AGENT_DASHBOARD_SNAPSHOT_DIR: snaps }) as unknown as NodeJS.ProcessEnv;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo });
const write = (rel: string, text: string) => writeFileSync(path.join(repo, rel), text);
const call = { session_id: "s1", tool_use_id: "toolu_1" };

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), "shell-diff-repo-"));
  snaps = mkdtempSync(path.join(os.tmpdir(), "shell-diff-snaps-"));
  git("init", "-q");
  write("a.txt", "one\ntwo\nthree\n");
  write("b.txt", "b1\n");
  write("e.txt", "move me\n");
  write("same.txt", "untouched\n");
  git("add", ".");
  git("commit", "-qm", "init");
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(snaps, { recursive: true, force: true });
});

describe("shell diffs from git (plugin hook)", () => {
  it("diffs files a command edits, creates, deletes and moves", () => {
    write("b.txt", "b1\nb2\n"); // already dirty before the command
    write("scratch.txt", "untracked\n"); // untracked before the command
    write("same.txt", "dirty but not touched by the command\n");
    expect(takeSnapshot({ ...call, cwd: repo }, env())).toBe(true);

    write("a.txt", "one\nTWO\nthree\n");
    write("b.txt", "b1\nb2\nb3\n");
    write("new.txt", "hello\n");
    unlinkSync(path.join(repo, "scratch.txt"));
    renameSync(path.join(repo, "e.txt"), path.join(repo, "f.txt"));

    const changes = collectChanges(call, env()) as Change[];
    const byName = Object.fromEntries(changes.map((c) => [path.basename(c.path), c]));
    expect(Object.keys(byName).sort()).toEqual(["a.txt", "b.txt", "e.txt", "f.txt", "new.txt", "scratch.txt"]);
    expect(byName["a.txt"]).toMatchObject({ path: path.join(repo, "a.txt"), operation: "edit", linesAdded: 1, linesRemoved: 1 });
    expect(byName["a.txt"].diff).toMatch(/^@@ .* @@\n one\n-two\n\+TWO\n three$/);
    // Only what this command added, not the earlier uncommitted line.
    expect(byName["b.txt"]).toMatchObject({ operation: "edit", linesAdded: 1, linesRemoved: 0 });
    expect(byName["b.txt"].diff).toContain("+b3");
    expect(byName["b.txt"].diff).not.toContain("+b2");
    expect(byName["new.txt"]).toMatchObject({ operation: "create", linesAdded: 1, diff: "@@ -0,0 +1 @@\n+hello" });
    expect(byName["scratch.txt"]).toMatchObject({ operation: "delete", linesRemoved: 1 });
    expect(byName["e.txt"]).toMatchObject({ operation: "delete" });
    expect(byName["f.txt"]).toMatchObject({ operation: "create" });
    // The snapshot is removed afterwards.
    expect(collectChanges(call, env())).toBeUndefined();
  });

  it("reports nothing for a command that changes nothing, and skips non-repositories", () => {
    takeSnapshot({ ...call, cwd: repo }, env());
    expect(collectChanges(call, env())).toEqual([]);
    const plain = mkdtempSync(path.join(os.tmpdir(), "shell-diff-plain-"));
    try {
      expect(takeSnapshot({ ...call, cwd: plain }, env())).toBe(false);
      expect(collectChanges(call, env())).toBeUndefined();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("works from a subdirectory and caps long diffs", () => {
    execFileSync("mkdir", ["-p", path.join(repo, "src")]);
    takeSnapshot({ ...call, cwd: path.join(repo, "src") }, env());
    write("src/big.txt", Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n"));
    const [c] = collectChanges(call, { ...env(), AGENT_DASHBOARD_SHELL_DIFF_KB: "1" }) as Change[];
    expect(c).toMatchObject({ path: path.join(repo, "src/big.txt"), operation: "create", linesAdded: 2000, truncated: true });
    expect(c.diff!.length).toBeLessThan(1100);
    expect(existsSync(path.join(snaps))).toBe(true);
  });

  it("keeps only hunks", () => {
    const raw = "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n";
    expect(hunksOf(raw, 1000)).toEqual({ diff: "@@ -1 +1 @@\n-a\n+b", added: 1, removed: 1, truncated: false });
    expect(hunksOf("Binary files /dev/null and b/x differ\n", 1000)?.diff).toBe("Binary file changed");
  });
});

describe("shell diffs in the dashboard", () => {
  const post = (extra: Record<string, unknown>) => ({
    hook_event_name: "PostToolUse",
    session_id: "s",
    tool_use_id: "b1",
    tool_name: "Bash",
    tool_input: { command: "sed -i '' 's/a/b/' src/a.ts && mv x.ts y.ts" },
    tool_response: { stdout: "" },
    ...extra,
  });

  it("turns captured changes into file changes and drops malformed ones", () => {
    const events = shellChangeEvents(
      post({
        agent_dashboard_shell_changes: [
          { path: "/w/src/a.ts", operation: "edit", diff: "@@ -1 +1 @@\n-a\n+b", linesAdded: 1, linesRemoved: 1 },
          { path: "relative.ts", operation: "edit" },
          { path: "/w/z.ts", operation: "explode" },
          "nonsense",
        ],
      }),
      "2026-01-01T10:00:00.000Z",
    );
    expect(events).toEqual([
      expect.objectContaining({ id: "b1:git:0", path: "/w/src/a.ts", operation: "edit", via: "shell", diffFrom: "git", diff: "@@ -1 +1 @@\n-a\n+b", linesAdded: 1, linesRemoved: 1, origin: "hook" }),
    ]);
    expect(shellChangeEvents(post({}), "2026-01-01T10:00:00.000Z")).toEqual([]);
  });

  it("prefers git changes over guesses from the command for the same call and path", () => {
    const at = "2026-01-01T10:00:00.000Z";
    const payload = post({
      agent_dashboard_shell_changes: [{ path: "/w/src/a.ts", operation: "edit", diff: "@@ -1 +1 @@\n-a\n+b", linesAdded: 1, linesRemoved: 1 }],
    });
    const live: SessionEvent[] = [hookPayloadToEvent(payload, at, 1)!, ...shellChangeEvents(payload, at)];
    const events = preferGitShellChanges([...live, ...fileChangesFromHooks(live, "/w")]);
    const changes = events.filter((e): e is FileChangeEvent => e.kind === "file_change");
    expect(changes.map((c) => [c.path, c.operation, c.diffFrom])).toEqual([
      ["/w/src/a.ts", "edit", "git"],
      // mv x.ts → y.ts: git saw nothing (e.g. ignored files), so the guesses stay.
      ["/w/x.ts", "delete", undefined],
      ["/w/y.ts", "create", undefined],
    ]);
  });
});
