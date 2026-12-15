import { describe, expect, it } from "vitest";
import { analyzeSession, detectIdleGaps, detectLoops, detectSessionEnd } from "@/lib/insights";
import { buildFlowGraph } from "@/lib/graph";
import { buildSession } from "@/lib/claude/parser";
import type { SessionEvent } from "@/lib/schema";

const T0 = Date.parse("2026-01-01T10:00:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const base = (id: string, s: number) => ({ id, sessionId: "s", timestamp: at(s), source: "claude-code" as const });
const prompt = (id: string, s: number, text = "do it"): SessionEvent => ({ ...base(id, s), kind: "user_prompt", text });
const reply = (id: string, s: number): SessionEvent => ({ ...base(id, s), kind: "assistant_message", text: "ok" });
const tool = (id: string, s: number, name: string, input: unknown, extra: Partial<SessionEvent> = {}): SessionEvent =>
  ({ ...base(id, s), kind: "tool_call", toolUseId: id, name, input, output: "out", durationMs: 1000, completedAt: at(s + 1), ...extra }) as SessionEvent;
const edit = (id: string, s: number): SessionEvent => ({ ...base(id, s), kind: "file_change", toolUseId: id, path: "/a.ts", operation: "edit" });

describe("detectLoops", () => {
  it("flags the same call with the same input three times", () => {
    const loops = detectLoops([
      prompt("p", 0),
      tool("t1", 1, "Bash", { command: "npm test" }),
      tool("r1", 2, "Read", { file_path: "/x" }),
      tool("t2", 3, "Bash", { command: "npm test" }),
      tool("r2", 4, "Read", { file_path: "/y" }),
      tool("t3", 5, "Bash", { command: "npm test" }),
    ]);
    expect(loops).toHaveLength(1);
    expect(loops[0]).toMatchObject({ tool: "Bash", count: 3, toolUseIds: ["t1", "t2", "t3"], detectedAt: 5000 });
  });

  it("flags two identical calls in a row and ignores key order", () => {
    const loops = detectLoops([tool("a", 1, "Grep", { pattern: "x", path: "/" }), tool("b", 2, "Grep", { path: "/", pattern: "x" })]);
    expect(loops).toHaveLength(1);
    expect(loops[0].count).toBe(2);
  });

  it("does not flag repeats separated by a file change", () => {
    const loops = detectLoops([
      tool("t1", 1, "Bash", { command: "npm test" }),
      tool("e1", 2, "Edit", { file_path: "/a.ts" }),
      edit("e1", 2),
      tool("t2", 3, "Bash", { command: "npm test" }),
      tool("e2", 4, "Edit", { file_path: "/b.ts" }),
      edit("e2", 4),
      tool("t3", 5, "Bash", { command: "npm test" }),
    ]);
    expect(loops).toEqual([]);
  });

  it("keeps subagents apart and ignores different inputs", () => {
    const loops = detectLoops([
      tool("a", 1, "Read", { file_path: "/x" }),
      { ...tool("b", 2, "Read", { file_path: "/x" }), agentId: "sub" } as SessionEvent,
      tool("c", 3, "Read", { file_path: "/y" }),
    ]);
    expect(loops).toEqual([]);
  });

  it("marks the tool node in the flow graph", () => {
    const events = [prompt("p", 0), tool("t1", 1, "Bash", { command: "ls" }), tool("t2", 2, "Bash", { command: "ls" }), reply("r", 3)];
    const node = buildFlowGraph(events).nodes.find((n) => n.id === "tool:0:Bash");
    expect(node).toMatchObject({ loop: 2, loopAt: 2000 });
  });
});

describe("detectIdleGaps", () => {
  it("separates waiting for the user, a silent agent and long tools", () => {
    const gaps = detectIdleGaps([
      prompt("p1", 0),
      reply("r1", 10),
      prompt("p2", 10 + 600), // user away for 10 minutes
      tool("t1", 620, "Bash", { command: "sleep" }, { durationMs: 300_000, completedAt: at(920) }),
      reply("r2", 925), // tool time is not idle time
      reply("r3", 925 + 180), // model silent for 3 minutes
    ]);
    expect(gaps.map((g) => [g.kind, g.durationMs / 1000])).toEqual([
      ["user", 600],
      ["tool", 300],
      ["model", 180],
    ]);
    expect(gaps[0].beforeEventId).toBe("p2");
  });

  it("ignores short pauses", () => {
    expect(detectIdleGaps([prompt("p", 0), reply("r", 60)])).toEqual([]);
  });
});

describe("detectSessionEnd", () => {
  it("reads the outcome from the last events", () => {
    expect(detectSessionEnd([prompt("p", 0), reply("r", 1)]).status).toBe("completed");
    expect(detectSessionEnd([prompt("p", 0)]).status).toBe("unanswered");
    expect(detectSessionEnd([prompt("p", 0), tool("t", 1, "Bash", {}, { output: undefined })]).status).toBe("cut-off");
    expect(detectSessionEnd([prompt("p", 0), tool("t", 1, "Bash", {}, { isError: true })]).status).toBe("error");
    expect(
      detectSessionEnd([prompt("p", 0), { ...base("e", 1), kind: "system", subtype: "api_error", text: "Overloaded" }]),
    ).toMatchObject({ status: "error", detail: "Overloaded" });
    expect(
      detectSessionEnd([prompt("p", 0), { ...base("e", 1), kind: "system", subtype: "api_error", text: "MessageAbortedError" }]).status,
    ).toBe("interrupted");
    expect(detectSessionEnd([prompt("p", 0), tool("t", 1, "Bash", {}, { output: undefined })], true)).toMatchObject({
      status: "running",
      detail: "Waiting for Bash",
    });
  });

  it("ignores bookkeeping lines and trusts a Stop hook", () => {
    const events: SessionEvent[] = [
      prompt("p", 0),
      tool("t", 1, "Bash", {}),
      { ...base("h", 2), kind: "system", subtype: "hook:Stop", origin: "hook" },
      { ...base("d", 3), kind: "system", subtype: "turn_duration", durationMs: 3000 },
    ];
    expect(detectSessionEnd(events).status).toBe("completed");
  });

  it("recognizes a Claude Code interrupt in a transcript", () => {
    const line = (o: object) => JSON.stringify(o);
    const text = [
      line({ type: "user", uuid: "u1", sessionId: "s", timestamp: at(0), message: { role: "user", content: "go" } }),
      line({
        type: "user",
        uuid: "u2",
        parentUuid: "u1",
        sessionId: "s",
        timestamp: at(5),
        message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] },
      }),
    ].join("\n");
    const session = buildSession("s", text);
    expect(session.summary.userPromptCount).toBe(1);
    expect(analyzeSession(session.events).end.status).toBe("interrupted");
  });
});
