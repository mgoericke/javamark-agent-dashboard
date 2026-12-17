import { describe, expect, it } from "vitest";
import { buildFlowGraph, layoutFlow, nodeHeight, type FlowGraph } from "@/lib/graph";
import { flowViewport, isLongGraph } from "@/lib/flow-view";
import type { SessionEvent } from "@/lib/schema";

const T0 = Date.parse("2026-01-01T10:00:00.000Z");

/** Turns with the given tools each; the first tool repeats the same call (possible loop). */
function session(turns: number, tools = ["Bash", "Glob"], loop = false): FlowGraph {
  const events: SessionEvent[] = [];
  let s = 0;
  const base = () => ({ id: `e${s}`, sessionId: "s", timestamp: new Date(T0 + s++ * 1000).toISOString(), source: "claude-code" as const });
  for (let t = 0; t < turns; t++) {
    events.push({ ...base(), kind: "user_prompt", text: `Turn ${t}` });
    for (const name of tools)
      for (let i = 0; i < (loop ? 4 : 1); i++)
        events.push({ ...base(), kind: "tool_call", toolUseId: `c${s}`, name, input: { command: `ls ${t}` }, output: "x", isError: false } as SessionEvent);
  }
  return buildFlowGraph(events);
}
const all = (n: number) => new Set(Array.from({ length: n }, (_, i) => i));
const size = { w: 1046, h: 540 };

describe("row heights", () => {
  it.each([["collapsed", all(8)], ["expanded", new Set<number>()]])("nodes with extra lines don't overlap (%s)", (_, collapsed) => {
    const g = layoutFlow(session(8, ["Bash", "Glob"], true), collapsed);
    expect(g.nodes.some((n) => n.loop)).toBe(true);
    for (const a of g.nodes)
      for (const b of g.nodes) if (a !== b && a.x === b.x && a.y <= b.y) expect(b.y - a.y).toBeGreaterThan(nodeHeight(a));
  });
});

describe("flowViewport", () => {
  const long = layoutFlow(session(20), all(17));
  const onScreen = (g: FlowGraph, id: string, v: { y: number; zoom: number }) => {
    const n = g.nodes.find((x) => x.id === id)!;
    return n.y * v.zoom + v.y >= 0 && (n.y + nodeHeight(n)) * v.zoom + v.y <= size.h;
  };

  it("shows a short session as a whole", () => {
    const g = session(2);
    expect(isLongGraph(g, size)).toBe(false);
    const v = flowViewport(g, size, "all");
    for (const n of g.nodes) expect(onScreen(g, n.id, v)).toBe(true);
  });

  it("treats a mid-length session that only fits zoomed far out as long", () => {
    const mid = session(3, ["Read", "Write", "Edit", "Bash", "Glob", "Grep"]);
    const fit = Math.min((size.w - 48) / Math.max(...mid.nodes.map((n) => n.x + 220)), (size.h - 48) / Math.max(...mid.nodes.map((n) => n.y + nodeHeight(n))));
    expect(fit).toBeLessThan(0.8);
    expect(isLongGraph(mid, size)).toBe(true);
  });

  it("starts a long session at its newest turn, readable", () => {
    expect(isLongGraph(long, size)).toBe(true);
    const v = flowViewport(long, size, "latest");
    expect(v.zoom).toBeGreaterThanOrEqual(0.6);
    for (const id of ["prompt:19", "agent:19", "tool:19:Glob"]) expect(onScreen(long, id, v)).toBe(true);
    expect(onScreen(long, "turn:0", v)).toBe(false);
  });

  it("can still show all of a long session, or one earlier turn", () => {
    const whole = flowViewport(long, size, "all");
    for (const n of long.nodes) expect(onScreen(long, n.id, whole)).toBe(true);
    expect(onScreen(long, "turn:3", flowViewport(long, size, "latest", 3))).toBe(true);
  });

  it("starts at the prompt when the turn is taller than the area", () => {
    const tall = session(3, Array.from({ length: 20 }, (_, i) => `Tool${i}`));
    const v = flowViewport(tall, size, "latest");
    expect(onScreen(tall, "prompt:2", v)).toBe(true);
    expect(onScreen(tall, "tool:2:Tool0", v)).toBe(true);
  });
});
