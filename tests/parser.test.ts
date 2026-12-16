import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildSession, parseTranscript, promptTitle, toolResultText } from "@/lib/claude/parser";
import type { FileChangeEvent, SessionEvent, ToolCallEvent } from "@/lib/schema";

const fixture = (name: string) =>
  readFileSync(path.join(__dirname, "fixtures", name), "utf8");
const main = fixture("basic-session.jsonl");
const sub = fixture("subagent-explore.jsonl");

const ofKind = <K extends SessionEvent["kind"]>(events: SessionEvent[], kind: K) =>
  events.filter((e): e is Extract<SessionEvent, { kind: K }> => e.kind === kind);

describe("parseTranscript", () => {
  const parsed = parseTranscript(main, { sessionId: "sess-basic" });

  it("counts invalid lines instead of throwing", () => {
    expect(parsed.invalidLines).toBe(1);
  });

  it("reads titles, cost and environment metadata", () => {
    expect(parsed.meta).toMatchObject({
      sessionId: "sess-basic",
      aiTitle: "Add greeting",
      costUsd: 0.42,
      cwd: "/tmp/demo",
      gitBranch: "main",
      agentVersion: "2.1.0",
    });
  });

  it("skips isMeta user lines and keeps typed prompts", () => {
    const prompts = ofKind(parsed.events, "user_prompt").map((e) => e.text);
    expect(prompts).toEqual(["Add a greeting to hello.ts", "(written late, happened first)"]);
  });

  it("counts usage once per API message, using the last line's numbers", () => {
    const usage = ofKind(parsed.events, "token_usage");
    expect(usage.map((u) => u.messageId)).toEqual([
      "msg_1",
      "msg_2",
      "msg_3",
      "msg_4",
      "msg_5",
      "msg_6",
    ]);
    expect(usage[0].usage).toEqual({
      input: 10,
      output: 20,
      cacheRead: 100,
      cacheCreation: 50,
      thinking: 3,
    });
  });

  it("pairs tool calls with their results and measures duration", () => {
    const calls = ofKind(parsed.events, "tool_call");
    const byName = Object.fromEntries(calls.map((c) => [c.name, c])) as Record<string, ToolCallEvent>;
    expect(byName.Read).toMatchObject({ output: "export const x = 1;", isError: false, durationMs: 500 });
    expect(byName.Bash).toMatchObject({ output: "exit code 1", isError: true, durationMs: 1000 });
    expect(byName.Task.output).toBe("No tests found.");
  });

  it("derives file changes with line counts from structuredPatch", () => {
    const changes = ofKind(parsed.events, "file_change");
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject<Partial<FileChangeEvent>>({
      path: "/tmp/demo/hello.ts",
      operation: "edit",
      linesAdded: 2,
      linesRemoved: 1,
      timestamp: "2026-01-01T10:00:06.500Z",
    });
    expect(changes[1]).toMatchObject({ path: "/tmp/demo/new.ts", operation: "create" });
  });

  it("emits a subagent event for Task tool calls", () => {
    expect(ofKind(parsed.events, "subagent")).toEqual([
      expect.objectContaining({
        toolUseId: "toolu_task",
        subagentType: "Explore",
        description: "Find tests",
      }),
    ]);
  });

  it("ignores synthetic assistant usage and unknown system subtypes", () => {
    expect(ofKind(parsed.events, "token_usage").some((u) => u.model === "<synthetic>")).toBe(false);
    expect(ofKind(parsed.events, "system").map((s) => s.subtype)).toEqual(["turn_duration"]);
  });

  it("marks sidechain lines with their agent id", () => {
    const s = parseTranscript(sub);
    expect(s.events.every((e) => e.agentId === "explore1")).toBe(true);
  });
});

describe("buildSession", () => {
  const session = buildSession("sess-basic", main, [{ agentId: "explore1", text: sub }]);
  const { summary, events } = session;

  it("returns events in chronological order, starting with session_start", () => {
    expect(events[0].kind).toBe("session_start");
    const times = events.map((e) => Date.parse(e.timestamp));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(events[1]).toMatchObject({ kind: "user_prompt", text: "(written late, happened first)" });
  });

  it("interleaves subagent events between the Task call and its result", () => {
    const taskIdx = events.findIndex((e) => e.id === "toolu_task");
    const subIdx = events.findIndex((e) => e.agentId === "explore1");
    expect(subIdx).toBeGreaterThan(taskIdx);
  });

  it("sums tokens across main agent and subagents, per model", () => {
    expect(summary.tokens).toEqual({
      input: 31,
      output: 85,
      cacheRead: 300,
      cacheCreation: 50,
      thinking: 3,
    });
    expect(summary.models).toEqual(["claude-test-1", "claude-test-2", "claude-test-small"]);
    expect(summary.tokensByModel["claude-test-small"]).toMatchObject({ input: 9, output: 7 });
  });

  it("builds tool usage statistics", () => {
    expect(summary.toolCallCount).toBe(6);
    expect(summary.toolUsage.Bash).toEqual({ count: 1, errors: 1, totalDurationMs: 1000 });
    expect(summary.toolUsage.Glob).toEqual({ count: 1, errors: 0, totalDurationMs: 400 });
  });

  it("summarizes title, timing and counts", () => {
    expect(summary).toMatchObject({
      id: "sess-basic",
      title: "Add greeting",
      startedAt: "2026-01-01T09:59:59.000Z",
      endedAt: "2026-01-01T10:00:21.600Z",
      durationMs: 22_600,
      activeDurationMs: 22_600,
      costUsd: 0.42,
      userPromptCount: 2,
      subagentCount: 1,
      filesChanged: ["/tmp/demo/hello.ts", "/tmp/demo/new.ts"],
    });
  });

  it("prefers a custom title and falls back to the first prompt", () => {
    const custom = main + '\n{"type":"custom-title","customTitle":"Mine","sessionId":"sess-basic"}';
    expect(buildSession("x", custom).summary.title).toBe("Mine");
    const plain = '{"type":"user","uuid":"1","sessionId":"p","timestamp":"2026-01-01T00:00:00Z","message":{"role":"user","content":"  Fix\\n the   bug  "}}';
    expect(buildSession("p", plain).summary.title).toBe("Fix the bug");
  });

  it("handles an empty transcript", () => {
    const empty = buildSession("e", "");
    expect(empty.events).toEqual([]);
    expect(empty.summary).toMatchObject({ title: "e", toolCallCount: 0, startedAt: undefined });
  });
});

describe("toolResultText", () => {
  it("flattens block arrays and marks images", () => {
    expect(
      toolResultText([
        { type: "text", text: "a" },
        { type: "image", source: {} },
      ]),
    ).toBe("a\n[image]");
  });
});

describe("promptTitle", () => {
  it("strips reminders and XML wrappers", () => {
    expect(
      promptTitle('<system-reminder>ctx</system-reminder><wake reason="x"><message id="1">Baue  ein\nDashboard</message></wake>'),
    ).toBe("Baue ein Dashboard");
    expect(promptTitle("<a></a>")).toBeUndefined();
  });
});

describe("file diffs", () => {
  const changes = parseTranscript(main).events.filter((e) => e.kind === "file_change");
  it("builds unified hunks from structuredPatch", () => {
    expect(changes[0]).toMatchObject({
      diff: '@@ -1,1 +1,2 @@\n-export const x = 1;\n+export const x = 2;\n+export const greeting = "hi";',
    });
  });
  it("renders created files as all-added lines", () => {
    expect(changes[1]).toMatchObject({ diff: "@@ -0,0 +1,2 @@\n+a\n+b", linesAdded: 2, linesRemoved: 0 });
  });
});

describe("user lines that nobody typed", () => {
  const line = (content: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ type: "user", uuid: `u-${Math.random()}`, timestamp: "2026-01-01T10:00:00.000Z", sessionId: "s", message: { role: "user", content }, ...extra });

  it("turns task notifications into system events, not prompts", () => {
    const { events } = parseTranscript(
      line("<task-notification><task-id>t1</task-id><status>completed</status></task-notification>"),
      { sessionId: "s" },
    );
    expect(events.map((e) => e.kind)).toEqual(["system"]);
    expect((events[0] as { subtype: string }).subtype).toBe("task-notification");
  });

  it("drops prompts that consist only of system reminders and strips them from real prompts", () => {
    const { events } = parseTranscript(
      [
        line("<system-reminder>injected context</system-reminder>"),
        line([{ type: "text", text: "<system-reminder>ctx</system-reminder>\nfix the failing test" }]),
      ].join("\n"),
      { sessionId: "s" },
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "user_prompt", text: "fix the failing test" });
  });
});
