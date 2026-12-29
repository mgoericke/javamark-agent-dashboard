import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildSession } from "@/lib/claude/parser";
import { buildFlowGraph, flowNodeEvents, layoutFlow } from "@/lib/graph";
import { nodeDetails } from "@/lib/node-details";
import type { SessionEvent } from "@/lib/schema";

const fixture = (n: string) => readFileSync(path.join(__dirname, "fixtures", n), "utf8");
const session = buildSession("sess-basic", fixture("basic-session.jsonl"), [
  { agentId: "explore1", text: fixture("subagent-explore.jsonl") },
]);
const graph = buildFlowGraph(session.events, "/tmp/demo");
const node = (id: string) => graph.nodes.find((n) => n.id === id);

describe("buildFlowGraph", () => {
  it("skips failed spawns when a child's thread ID was never returned", () => {
    const base = { source: "codex" as const, sessionId: "codex-main", timestamp: "2026-01-01T10:00:00Z" };
    const spawn = (id: string, isError: boolean): SessionEvent[] => [
      { ...base, kind: "tool_call", id, toolUseId: id, name: "spawn_agent", input: {}, isError },
      { ...base, kind: "subagent", id: id + ":subagent", toolUseId: id, subagentType: id },
    ];
    const flow = buildFlowGraph([
      ...spawn("reader", true),
      ...spawn("tester", false),
      { ...base, kind: "tool_call", id: "run", toolUseId: "run", name: "exec_command", input: { cmd: "pytest" }, agentId: "child" },
    ]);
    expect(flow.nodes.find((n) => n.label === "Tests")?.parent).toBe("subagent:tester");
  });

  it("keeps a spawn_agent call visible when there is no corresponding subagent", () => {
    const tool: SessionEvent = {
      source: "opencode", sessionId: "ses_example", kind: "tool_call", id: "tool", name: "spawn_agent",
      toolUseId: "a", input: {}, output: "done", timestamp: "2026-01-01T10:00:00Z",
    };
    expect(buildFlowGraph([tool]).eventNodes?.[tool.id]).toBeDefined();
  });

  it("creates prompt → agent nodes per turn", () => {
    expect(graph.nodes.filter((n) => n.kind === "prompt")).toHaveLength(2);
    expect(graph.edges.some((e) => e.source === "prompt:1" && e.target === "agent:1")).toBe(true);
  });

  it("groups tool calls per turn and tool name", () => {
    const tools = graph.nodes.filter((n) => n.kind === "tool" && !n.id.startsWith("subagent"));
    expect(tools.map((t) => t.label).sort()).toEqual(["Bash", "Edit", "Read", "Write"]);
    expect(node("tool:1:Bash")?.errors).toBe(1);
  });

  it("represents Task calls as subagent nodes with their own tools", () => {
    const sub = node("subagent:toolu_task");
    expect(sub).toMatchObject({ kind: "subagent", label: "Explore", sublabel: "Find tests" });
    expect(node("subagent:toolu_task:tool:Glob")?.hits).toHaveLength(1);
    expect(node("tool:1:Task")).toBeUndefined();
  });

  it("links file nodes to the tool that changed them", () => {
    expect(node("file:/tmp/demo/hello.ts")?.label).toBe("hello.ts");
    expect(graph.edges.some((e) => e.source === "tool:1:Edit" && e.target === "file:/tmp/demo/hello.ts")).toBe(
      true,
    );
  });

  it("provides sorted replay steps and node positions without overlap per column", () => {
    expect(graph.steps).toEqual([...graph.steps].sort((a, b) => a - b));
    const seen = new Set(graph.nodes.map((n) => `${n.x}:${n.y}`));
    expect(seen.size).toBe(graph.nodes.length);
  });
});

describe("flowNodeEvents / nodeDetails", () => {
  const members = flowNodeEvents(session.events, "/tmp/demo");

  it("collects the events behind each node", () => {
    expect(members.get("prompt:1")?.map((e) => e.kind)).toEqual(["user_prompt"]);
    expect(members.get("tool:1:Bash")?.map((e) => e.kind)).toEqual(["tool_call"]);
    expect(members.get("agent:1")?.some((e) => e.kind === "token_usage")).toBe(true);
    expect(members.get("subagent:toolu_task")?.map((e) => e.kind)).toEqual(
      expect.arrayContaining(["subagent", "tool_call", "assistant_message"]),
    );
  });

  it("returns highlighted diffs and token sums", async () => {
    const file = await nodeDetails(session.events, "file:/tmp/demo/hello.ts", "/tmp/demo");
    const change = file?.events.find((e) => e.kind === "file_change");
    expect(change).toBeDefined();
    expect((change as { diffHtml?: string }).diffHtml).toContain("shiki");
    const agent = await nodeDetails(session.events, "agent:1", "/tmp/demo");
    expect(agent?.tokens?.output).toBeGreaterThan(0);
    expect(await nodeDetails(session.events, "nope")).toBeUndefined();
  });
});

describe("layoutFlow", () => {
  it("collapses a turn into one summary node and reroutes its edges", () => {
    const collapsed = layoutFlow(graph, new Set([1]));
    const sum = collapsed.nodes.find((n) => n.id === "turn:1");
    expect(sum).toMatchObject({ kind: "turn", label: "Add a greeting to hello.ts" });
    expect(sum?.sublabel).toContain("tool calls");
    expect(collapsed.nodes.some((n) => n.id === "tool:1:Bash")).toBe(false);
    expect(collapsed.edges.some((e) => e.source === "turn:1" && e.target === "file:/tmp/demo/hello.ts")).toBe(true);
    expect(collapsed.edges.every((e) => e.source !== e.target)).toBe(true);
  });

  it("makes collapsed graphs shorter", () => {
    const height = (g: typeof graph) => Math.max(...g.nodes.filter((n) => n.kind !== "file").map((n) => n.y));
    expect(height(layoutFlow(graph, new Set([0, 1])))).toBeLessThan(height(graph));
  });
});

describe("file reads", () => {
  const T0 = Date.parse("2026-01-01T10:00:00.000Z");
  const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
  const base = (id: string, sec: number) => ({ id, sessionId: "s", timestamp: at(sec), source: "claude-code" as const });
  const call = (id: string, sec: number, name: string, input: unknown, isError = false): SessionEvent =>
    ({ ...base(id, sec), kind: "tool_call", toolUseId: id, name, input, output: "x", isError }) as SessionEvent;
  const events: SessionEvent[] = [
    { ...base("p", 0), kind: "user_prompt", text: "fix" },
    call("r1", 1, "Read", { file_path: "/w/src/a.ts" }),
    call("r2", 2, "read", { filePath: "src/b.ts" }),
    call("g1", 3, "Grep", { pattern: "x", path: "/w/src" }),
    call("g2", 4, "Grep", { pattern: "x", path: "/w/src/c.ts" }),
    call("r3", 5, "Read", { file_path: "/w/missing.ts" }, true),
    call("e1", 6, "Edit", { file_path: "/w/src/a.ts" }),
    { ...base("e1:f", 6), kind: "file_change", toolUseId: "e1", path: "/w/src/a.ts", operation: "edit" },
  ];
  const g = buildFlowGraph(events, "/w");

  it("draws dashed read edges from the reading tool to the file", () => {
    const reads = g.edges.filter((e) => e.kind === "read").map((e) => `${e.source} ${e.target}`);
    expect(reads.sort()).toEqual(["tool:0:Grep file:/w/src/c.ts", "tool:0:Read file:/w/src/a.ts", "tool:0:read file:/w/src/b.ts"]);
    expect(g.nodes.some((n) => n.id === "file:/w/src")).toBe(false); // Grep on a directory
    expect(g.nodes.some((n) => n.id === "file:/w/missing.ts")).toBe(false); // failed read
  });

  it("marks when a read file is changed", () => {
    expect(g.nodes.find((n) => n.id === "file:/w/src/a.ts")?.changedAt).toBe(6000);
    expect(g.nodes.find((n) => n.id === "file:/w/src/b.ts")?.changedAt).toBeUndefined();
    expect(g.edges.some((e) => e.source === "tool:0:Edit" && e.target === "file:/w/src/a.ts" && !e.kind)).toBe(true);
  });

  it("keeps read edges apart from change edges when a turn is collapsed", () => {
    const collapsed = layoutFlow(g, new Set([0]));
    const toA = collapsed.edges.filter((e) => e.source === "turn:0" && e.target === "file:/w/src/a.ts");
    expect(toA.map((e) => e.kind ?? "change").sort()).toEqual(["change", "read"]);
  });
});
