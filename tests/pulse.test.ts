import { describe, expect, it } from "vitest";
import { pulseOf, PULSE_BEATS } from "@/lib/pulse";
import { assignSlots, pulseCells, spreadOrder } from "@/lib/pulse-layout";
import { summarize } from "@/lib/claude/parser";
import type { SessionEvent } from "@/lib/schema";

const T0 = Date.parse("2026-01-01T10:00:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const base = (id: string, s: number) => ({ id, sessionId: "s", timestamp: at(s), source: "claude-code" as const });
const tool = (id: string, s: number, name: string, input: unknown, extra: Partial<SessionEvent> = {}): SessionEvent =>
  ({ ...base(id, s), kind: "tool_call", toolUseId: id, name, input, output: "ok", durationMs: 1000, completedAt: at(s + 1), ...extra }) as SessionEvent;

const events: SessionEvent[] = [
  { ...base("start", 0), kind: "session_start", cwd: "/w/app" },
  { ...base("p", 1), kind: "user_prompt", text: "Fix the bug\nplease" },
  tool("r1", 2, "Read", { file_path: "/w/app/src/a.ts" }),
  tool("e1", 3, "Edit", { file_path: "/w/app/src/a.ts" }),
  { ...base("f1", 3), kind: "file_change", toolUseId: "e1", path: "/w/app/src/a.ts", operation: "edit", linesAdded: 2, linesRemoved: 1 },
  tool("t1", 4, "Bash", { command: "npx vitest run" }, { output: "Tests  1 failed | 3 passed (4)", isError: true }),
  tool("t2", 6, "Bash", { command: "npx vitest run" }, { output: "Tests  4 passed (4)" }),
  tool("g1", 7, "Grep", { pattern: "foo", path: "src" }),
  tool("run", 8, "Bash", { command: "npm run dev" }, { output: undefined, completedAt: undefined }),
];

const session = (evs: SessionEvent[], live: boolean) => ({ events: evs, summary: summarize("s", evs, { cwd: "/w/app" }), live });

describe("pulseOf", () => {
  const p = pulseOf(session(events, true), T0 + 10_000);

  it("turns events into beats: prompt, read, file change (not the Edit call), tests, tools", () => {
    expect(p.beats.map((b) => `${b.kind}:${b.label}`)).toEqual([
      "prompt:Prompt",
      "read:a.ts",
      "file:a.ts",
      "test:vitest",
      "test:vitest",
      "tool:Grep",
      "tool:Bash",
    ]);
    expect(p.beats[0].detail).toBe("Fix the bug");
    expect(p.beats.filter((b) => b.kind === "test").map((b) => b.status)).toEqual(["fail", "pass"]);
    expect(p.beats.at(-1)?.status).toBe("running");
  });

  it("collects files with reads and changes, relative to the project", () => {
    expect(p.files).toEqual([
      expect.objectContaining({ path: "/w/app/src/a.ts", name: "src/a.ts", changes: 1, reads: 1, added: 2, removed: 1 }),
    ]);
    expect(p.filesChanged).toBe(1);
  });

  it("reports health: last test green, test history, a running call", () => {
    expect(p.health.lastTest).toMatchObject({ status: "pass", runner: "vitest" });
    expect(p.health.testRuns.map((r) => r.status)).toEqual(["fail", "pass"]);
    expect(p.health.testRuns[0].at).toBe(T0 + 4000);
    expect(p.now).toBe("Bash npm run dev");
    expect(p.project).toBe("app");
    expect(p.callsPerMin).toBeGreaterThan(0);
  });

  it("shows no running call for an ended session", () => {
    expect(pulseOf(session(events, false)).now).toBeUndefined();
  });

  it("keeps only the last beats of a long session", () => {
    const long: SessionEvent[] = Array.from({ length: 500 }, (_, i) => tool(`x${i}`, i, "Grep", { pattern: String(i) }));
    const q = pulseOf(session(long, false));
    expect(q.beats).toHaveLength(PULSE_BEATS);
    expect(q.beats.at(-1)?.id).toBe("x499");
  });
});

describe("pulse layout", () => {
  const area = { x: 0, y: 0, w: 1200, h: 600 };
  it("lays out one cell per session", () => {
    expect(pulseCells(1, area)).toEqual([area]);
    expect(pulseCells(2, area).map((r) => r.x)).toEqual([0, 600]);
    expect(pulseCells(3, area)).toHaveLength(3);
    // The incomplete last row is centered.
    expect(pulseCells(3, area)[2].x).toBe(300);
    expect(pulseCells(5, area)[3].x).toBe(200);
  });

  it("spreads slots and keeps a file in its slot", () => {
    expect(new Set(spreadOrder(10)).size).toBe(10);
    const a = assignSlots(new Map(), ["a", "b", "c"], 10);
    const b = assignSlots(a, ["d", "b", "c"], 10);
    expect(b.get("b")).toBe(a.get("b"));
    expect(b.get("c")).toBe(a.get("c"));
    expect(b.get("d")).toBe(a.get("a"));
  });
});
