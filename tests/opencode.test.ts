import { mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFlowGraph } from "@/lib/graph";
import { hunksOnly } from "@/lib/opencode/parser";
import type { FileChangeEvent, SessionEvent, SubagentEvent, ToolCallEvent } from "@/lib/schema";

/*
 * Two OpenCode databases, one per storage layout, with the same story:
 * a prompt, reasoning, an edit (with diff), a subagent in a child session, a failed bash call.
 */
const root = mkdtempSync(path.join(os.tmpdir(), "agent-dashboard-oc-"));
const dataDir = path.join(root, "opencode");
const T = Date.UTC(2026, 11, 1, 9, 0, 0);
const at = (s: number) => T + s * 1000;
const PATCH = "Index: src/a.ts\n===\n--- src/a.ts\n+++ src/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n";

const V1_ROOT = "ses_v1root";
const V1_CHILD = "ses_v1child";
const V2_ROOT = "ses_v2root";
const V2_CHILD = "ses_v2child";

function v1Db(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, title TEXT,
      version TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
  `);
  const ses = db.prepare("INSERT INTO session VALUES (?, 'p', ?, 's', '/home/dev/oc-demo', ?, '1.19.6', ?, ?)");
  ses.run(V1_ROOT, null, "Fix the greeting", at(0), at(20));
  ses.run(V1_CHILD, V1_ROOT, "Child session - 2026-12-01", at(6), at(9));
  const msg = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)");
  const part = db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)");
  const assistant = (id: string, session: string, s: number, extra = {}) =>
    msg.run(id, session, at(s), at(s + 1), JSON.stringify({
      role: "assistant", time: { created: at(s), completed: at(s + 1) }, modelID: "claude-sonnet-5-5", providerID: "anthropic",
      mode: "build", agent: "build", path: { cwd: "/home/dev/oc-demo", root: "/home/dev/oc-demo" }, cost: 0.01,
      tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 1000, write: 50 } }, ...extra,
    }));
  msg.run("msg_01", V1_ROOT, at(1), at(1), JSON.stringify({ role: "user", time: { created: at(1) }, agent: "build" }));
  part.run("prt_01", "msg_01", V1_ROOT, at(1), at(1), JSON.stringify({ type: "text", text: "Fix the greeting in a.ts" }));
  part.run("prt_02", "msg_01", V1_ROOT, at(1), at(1), JSON.stringify({ type: "text", text: "<file>…</file>", synthetic: true }));
  assistant("msg_02", V1_ROOT, 2);
  part.run("prt_03", "msg_02", V1_ROOT, at(2), at(2), JSON.stringify({ type: "step-start" }));
  part.run("prt_04", "msg_02", V1_ROOT, at(2), at(2), JSON.stringify({ type: "reasoning", text: "Look at a.ts", time: { start: at(2) } }));
  part.run("prt_05", "msg_02", V1_ROOT, at(3), at(4), JSON.stringify({
    type: "tool", callID: "call_edit", tool: "edit",
    state: { status: "completed", input: { filePath: "/home/dev/oc-demo/src/a.ts", oldString: "old", newString: "new" },
      output: "Edit applied", title: "src/a.ts", metadata: { diff: PATCH, filediff: { file: "/home/dev/oc-demo/src/a.ts", patch: PATCH, additions: 1, deletions: 1 } },
      time: { start: at(3), end: at(4) } },
  }));
  part.run("prt_06", "msg_02", V1_ROOT, at(5), at(10), JSON.stringify({
    type: "tool", callID: "call_task", tool: "task",
    state: { status: "completed", input: { subagent_type: "explore", description: "Find callers", prompt: "Find callers of greet" },
      output: "Two callers", title: "Find callers", metadata: { sessionId: V1_CHILD }, time: { start: at(5), end: at(10) } },
  }));
  part.run("prt_07", "msg_02", V1_ROOT, at(11), at(12), JSON.stringify({
    type: "tool", callID: "call_bash", tool: "bash",
    state: { status: "error", input: { command: "npm test" }, error: "exit 1", time: { start: at(11), end: at(12) } },
  }));
  part.run("prt_08", "msg_02", V1_ROOT, at(13), at(13), JSON.stringify({ type: "text", text: "Done.", time: { start: at(13) } }));
  part.run("prt_09", "msg_02", V1_ROOT, at(13), at(13), JSON.stringify({ type: "step-finish", reason: "stop", cost: 0.01, tokens: {} }));
  // child session (the subagent)
  msg.run("msg_c1", V1_CHILD, at(6), at(6), JSON.stringify({ role: "user", time: { created: at(6) }, agent: "explore" }));
  part.run("prt_c1", "msg_c1", V1_CHILD, at(6), at(6), JSON.stringify({ type: "text", text: "Find callers of greet" }));
  assistant("msg_c2", V1_CHILD, 7, { modelID: "claude-haiku-5-5" });
  part.run("prt_c2", "msg_c2", V1_CHILD, at(7), at(8), JSON.stringify({
    type: "tool", callID: "call_grep", tool: "grep",
    state: { status: "completed", input: { pattern: "greet" }, output: "a.ts:1", title: "greet", metadata: {}, time: { start: at(7), end: at(8) } },
  }));
  db.close();
}

function v2Db(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, title TEXT,
      version TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
  `);
  const ses = db.prepare("INSERT INTO session_v2 VALUES (?, 'p', ?, 's', '/home/dev/oc-two', ?, '2.5.1', ?, ?)");
  ses.run(V2_ROOT, null, "Refactor the parser", at(0), at(20));
  ses.run(V2_CHILD, V2_ROOT, null, at(6), at(9));
  const msg = db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)");
  const part = db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const tokens = { input: 200, output: 40, reasoning: 10, cache: { read: 2000, write: 0 } };
  msg.run("msg_u1", V2_ROOT, "user", 1, at(1), at(1), JSON.stringify({ time: { created: at(1) }, text: "Refactor parse()" }));
  msg.run("msg_a1", V2_ROOT, "assistant", 2, at(2), at(13), JSON.stringify({
    time: { created: at(2), completed: at(13) }, agent: "build", model: { id: "gpt-6", providerID: "openai" }, cost: 0.02, tokens,
    content: [{ type: "text", text: "Refactored." }],
  }));
  // newer builds keep the assistant content in session_part rows
  part.run("msg_a1", V2_ROOT, 0, "reasoning", null, at(2), at(2), JSON.stringify({ type: "reasoning", text: "Plan the refactor" }));
  part.run("msg_a1", V2_ROOT, 1, "tool", "call_w", at(3), at(4), JSON.stringify({
    type: "tool", id: "call_w", name: "edit",
    state: { status: "completed", input: { path: "src/parse.ts", oldString: "a", newString: "b" },
      content: [{ type: "text", text: "Edited src/parse.ts (1 replacement)" }],
      metadata: { files: [{ file: "src/parse.ts", patch: PATCH, additions: 1, deletions: 1, status: "modified" }] } },
    time: { created: at(3), completed: at(4) },
  }));
  part.run("msg_a1", V2_ROOT, 2, "tool", "call_s", at(5), at(10), JSON.stringify({
    type: "tool", id: "call_s", name: "subagent",
    state: { status: "completed", input: { agent: "explore", description: "Scan usages", prompt: "Scan usages of parse" },
      content: [{ type: "text", text: "Started" }], metadata: { sessionID: V2_CHILD, status: "running" } },
    time: { created: at(5), completed: at(10) },
  }));
  // the same file again, this time with an absolute path (write)
  part.run("msg_a1", V2_ROOT, 3, "tool", "call_w2", at(4), at(5), JSON.stringify({
    type: "tool", id: "call_w2", name: "write",
    state: { status: "completed", input: { path: "/home/dev/oc-two/src/parse.ts", content: "b\n" },
      content: [{ type: "text", text: "Wrote src/parse.ts" }], metadata: {} },
    time: { created: at(4), completed: at(5) },
  }));
  part.run("msg_a1", V2_ROOT, 4, "tool", "call_sh", at(11), at(11), JSON.stringify({
    type: "tool", id: "call_sh", name: "shell",
    state: { status: "running", input: { command: "npm test" }, metadata: {} },
    time: { created: at(11) },
  }));
  msg.run("msg_c1", V2_CHILD, "user", 1, at(6), at(6), JSON.stringify({ time: { created: at(6) }, text: "Scan usages of parse" }));
  msg.run("msg_c2", V2_CHILD, "assistant", 2, at(7), at(8), JSON.stringify({
    time: { created: at(7) }, agent: "explore", model: { id: "gpt-6-mini", providerID: "openai" }, tokens,
    content: [{ type: "tool", id: "call_g", name: "grep", state: { status: "error", input: { pattern: "parse" }, error: { type: "x", message: "no rg" } }, time: { created: at(7), completed: at(8) } }],
  }));
  msg.run("msg_i", V2_ROOT, "idle", 3, at(14), at(14), JSON.stringify({ time: { created: at(14) }, outcome: "succeeded" }));
  return db; // left open: WAL stays, like a running OpenCode
}

let store: typeof import("@/lib/claude/store");
let oc: typeof import("@/lib/opencode/store");
let fulltext: typeof import("@/lib/claude/fulltext");
let v2: DatabaseSync;
beforeAll(async () => {
  mkdirSync(dataDir, { recursive: true });
  process.env.OPENCODE_DATA_DIR = dataDir;
  process.env.CLAUDE_PROJECTS_DIR = path.join(root, "claude-projects");
  process.env.AGENT_DASHBOARD_HOME = path.join(root, "home");
  v1Db(path.join(dataDir, "opencode.db"));
  v2 = v2Db(path.join(dataDir, "opencode-beta.db"));
  store = await import("@/lib/claude/store");
  oc = await import("@/lib/opencode/store");
  fulltext = await import("@/lib/claude/fulltext");
});
afterAll(() => {
  oc.closeOpenCode();
  v2.close();
});

const ofKind = <K extends SessionEvent["kind"]>(events: SessionEvent[], kind: K) =>
  events.filter((e): e is Extract<SessionEvent, { kind: K }> => e.kind === kind);

describe("OpenCode session list", () => {
  it("lists root sessions of both layouts, not the subagent sessions", async () => {
    const list = await store.listSessions();
    expect(list.map((s) => s.id).sort()).toEqual([V1_ROOT, V2_ROOT]);
    expect(list.every((s) => s.source === "opencode")).toBe(true);
    const v1 = list.find((s) => s.id === V1_ROOT)!;
    expect(v1).toMatchObject({ title: "Fix the greeting", cwd: "/home/dev/oc-demo", agentVersion: "1.19.6", toolCallCount: 4 });
  });
});

describe("OpenCode 1.x (message/part tables)", () => {
  it("turns parts into events", async () => {
    const s = (await store.getSession(V1_ROOT))!;
    const prompts = ofKind(s.events, "user_prompt");
    expect(prompts.map((p) => [p.text, p.agentId])).toEqual([
      ["Fix the greeting in a.ts", undefined],
      ["Find callers of greet", V1_CHILD],
    ]);
    expect(ofKind(s.events, "thinking").map((e) => e.text)).toEqual(["Look at a.ts"]);
    expect(ofKind(s.events, "assistant_message").map((e) => e.text)).toEqual(["Done."]);
    const calls = ofKind(s.events, "tool_call");
    expect(calls.map((c) => c.name)).toEqual(["edit", "task", "grep", "bash"]);
    const bash = calls.find((c) => c.name === "bash") as ToolCallEvent;
    expect(bash).toMatchObject({ isError: true, output: "exit 1", durationMs: 1000 });
  });

  it("reads diffs, subagents, tokens and cost", async () => {
    const s = (await store.getSession(V1_ROOT))!;
    const [change] = ofKind(s.events, "file_change") as FileChangeEvent[];
    expect(change).toMatchObject({ path: "/home/dev/oc-demo/src/a.ts", operation: "edit", linesAdded: 1, linesRemoved: 1, toolUseId: "call_edit" });
    expect(change.diff).toBe("@@ -1,2 +1,2 @@\n-old\n+new\n ctx");
    const [sub] = ofKind(s.events, "subagent") as SubagentEvent[];
    expect(sub).toMatchObject({ subagentType: "explore", description: "Find callers", prompt: "Find callers of greet" });
    // two assistant messages: reasoning counts as output
    expect(s.summary.tokens).toEqual({ input: 200, output: 50, cacheRead: 2000, cacheCreation: 100, thinking: 10 });
    expect(s.summary.costUsd).toBeCloseTo(0.02);
    expect(s.summary.models).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    expect(s.summary.userPromptCount).toBe(1);
  });

  it("puts the subagent's tools under the subagent node in the flow graph", async () => {
    const s = (await store.getSession(V1_ROOT))!;
    const g = buildFlowGraph(s.events, s.summary.cwd);
    const ids = g.nodes.map((n) => n.id);
    expect(ids).toContain("subagent:call_task");
    expect(ids).toContain("subagent:call_task:tool:grep");
    expect(ids).not.toContain("tool:0:task");
    expect(ids).toContain("file:/home/dev/oc-demo/src/a.ts");
  });
});

describe("OpenCode 2.x (session_message/session_part tables)", () => {
  it("reads parts from session_part and inline content", async () => {
    const s = (await store.getSession(V2_ROOT))!;
    expect(s.summary.title).toBe("Refactor the parser");
    expect(ofKind(s.events, "thinking").map((e) => e.text)).toEqual(["Plan the refactor"]);
    expect(ofKind(s.events, "assistant_message").map((e) => e.text)).toEqual(["Refactored."]);
    const calls = ofKind(s.events, "tool_call");
    expect(calls.map((c) => c.name)).toEqual(["edit", "write", "subagent", "grep", "shell"]);
    expect(calls.find((c) => c.name === "shell")!.output).toBeUndefined(); // still running
    expect(calls.find((c) => c.name === "grep")).toMatchObject({ isError: true, output: "no rg", agentId: V2_CHILD });
    const changes = ofKind(s.events, "file_change");
    expect(changes[0]).toMatchObject({ path: "/home/dev/oc-two/src/parse.ts", operation: "edit", linesAdded: 1 });
    // relative (edit) and absolute (write) paths of the same file count as one file
    expect(changes.map((c) => c.path)).toEqual(["/home/dev/oc-two/src/parse.ts", "/home/dev/oc-two/src/parse.ts"]);
    expect(s.summary.filesChanged).toEqual(["/home/dev/oc-two/src/parse.ts"]);
    expect(ofKind(s.events, "subagent")[0]).toMatchObject({ subagentType: "explore", description: "Scan usages" });
    expect(s.summary.tokens.output).toBe(100);
    expect(s.summary.costUsd).toBeCloseTo(0.02);
  });

  it("notices new rows (live updates)", async () => {
    const before = (await oc.openCodeFingerprints()).get(V2_ROOT);
    v2.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "msg_u2", V2_ROOT, "user", 4, at(30), at(30), JSON.stringify({ time: { created: at(30) }, text: "And add tests" }),
    );
    const after = (await oc.openCodeFingerprints()).get(V2_ROOT);
    expect(after).not.toBe(before);
    const s = (await store.getSession(V2_ROOT))!;
    expect(ofKind(s.events, "user_prompt").filter((p) => !p.agentId).map((p) => p.text)).toEqual(["Refactor parse()", "And add tests"]);
  });

  it("reads files changed by a finished shell call", async () => {
    v2.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("msg_a1", V2_ROOT, 5, "tool", "call_mv", at(31), at(32), JSON.stringify({
      type: "tool", id: "call_mv", name: "shell",
      state: { status: "completed", input: { command: "mv src/parse.ts src/parser.ts" }, content: [], metadata: {} },
      time: { created: at(31), completed: at(32) },
    }));
    const s = (await store.getSession(V2_ROOT))!;
    expect(ofKind(s.events, "file_change").filter((c) => c.via === "shell").map((c) => [c.toolUseId, c.operation, c.path])).toEqual([
      ["call_mv", "delete", "/home/dev/oc-two/src/parse.ts"],
      ["call_mv", "create", "/home/dev/oc-two/src/parser.ts"],
    ]);
  });

  it("loads full texts from the database", async () => {
    const r = await fulltext.loadFullText({ sessionId: V2_ROOT, eventId: "msg_a1:2:subagent", field: "prompt" });
    expect(r).toEqual({ status: "ok", text: "Scan usages of parse" });
  });
});

describe("hunksOnly", () => {
  it("drops the file header and the no-newline marker", () => {
    expect(hunksOnly("--- a\n+++ b\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n")).toBe("@@ -1 +1 @@\n-a\n+b");
    expect(hunksOnly("Index: x\n")).toBeUndefined();
  });
});
