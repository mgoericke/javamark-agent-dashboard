import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readLines, type Line } from "@/lib/claude/lines";
import { assembleSession, TranscriptParser } from "@/lib/claude/parser";
import type { ToolCallEvent } from "@/lib/schema";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "agent-dashboard-limits-"));

async function collect(file: string, max: number) {
  const out: Line[] = [];
  for await (const l of readLines(file, max)) out.push(l);
  return out;
}

const ts = (s: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
const toolUse = (id: string, s: number, input: unknown = { command: "ls" }) =>
  JSON.stringify({
    type: "assistant",
    uuid: `a-${id}`,
    sessionId: "s1",
    timestamp: ts(s),
    message: { id: `m-${id}`, role: "assistant", model: "m", content: [{ type: "tool_use", id, name: "Bash", input }] },
  });
const toolResult = (id: string, s: number, content: string) =>
  JSON.stringify({
    type: "user",
    uuid: `u-${id}`,
    sessionId: "s1",
    timestamp: ts(s),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
  });

describe("readLines", () => {
  it("splits lines across chunk boundaries and handles a missing final newline", async () => {
    const dir = tmp();
    const file = path.join(dir, "a.jsonl");
    const long = "x".repeat(1_500_000); // longer than one 1 MB read chunk
    writeFileSync(file, `one\n${long}\n\nthree`);
    const lines = await collect(file, 8 << 20);
    expect(lines.map((l) => (l.oversized ? "!" : l.text.length))).toEqual([3, 1_500_000, 5]);
  });

  it("keeps only head and tail of lines above the limit", async () => {
    const dir = tmp();
    const file = path.join(dir, "b.jsonl");
    const big = `{"type":"user"${"y".repeat(3_000_000)}"timestamp":"end"}`;
    writeFileSync(file, `small\n${big}\nafter\n`);
    const lines = await collect(file, 1 << 20);
    expect(lines).toHaveLength(3);
    const over = lines[1];
    expect(over.oversized).toBe(true);
    if (!over.oversized) return;
    expect(over.bytes).toBe(big.length);
    expect(over.head.startsWith('{"type":"user"')).toBe(true);
    expect(over.head.length).toBeLessThanOrEqual(64 * 1024);
    expect(over.tail.endsWith('"timestamp":"end"}')).toBe(true);
    expect(lines[2]).toMatchObject({ text: "after", offset: 6 + big.length + 1 });
    expect(over.offset).toBe(6);
  });
});

describe("TranscriptParser limits", () => {
  it("caps long texts and flags the event", () => {
    const p = new TranscriptParser({ sessionId: "s1", textLimit: 100 });
    p.addLine(toolUse("t1", 1, { command: "c".repeat(500) }));
    p.addLine(toolResult("t1", 2, "o".repeat(1000)));
    const call = p.result().events.find((e) => e.kind === "tool_call") as ToolCallEvent;
    expect(call.truncated).toBe(true);
    expect(call.output!.startsWith("o".repeat(100))).toBe(true);
    expect(call.output).toContain("900 more characters not loaded");
    expect((call.input as { command: string }).command).toContain("400 more characters not loaded");
  });

  it("skips api-request-blob lines without parsing them", () => {
    const p = new TranscriptParser({ sessionId: "s1" });
    p.addLine('{"type":"api-request-blob","sessionId":"s1",' + "broken json on purpose");
    expect(p.result().invalidLines).toBe(0);
    expect(p.result().events).toHaveLength(0);
  });

  it("completes a tool call whose result line was too large to load", () => {
    const p = new TranscriptParser({ sessionId: "s1", maxLineBytes: 8 << 20 });
    p.addLine(toolUse("t2", 1));
    const line = toolResult("t2", 4, "z".repeat(50));
    p.addOversized(line.slice(0, 200), line.slice(-200), 600_000_000);
    const { events, omittedLines } = p.result();
    const call = events.find((e) => e.kind === "tool_call") as ToolCallEvent;
    expect(omittedLines).toBe(1);
    expect(call.omittedBytes).toBe(600_000_000);
    expect(call.output).toContain("572.2 MB");
    expect(call.completedAt).toBe(ts(4));
    expect(call.durationMs).toBe(3000);

    const session = assembleSession("s1", p.result());
    expect(session.summary.omittedLines).toBe(1);
    expect(session.summary.truncatedEvents).toBe(1);
  });

  it("ignores oversized lines of other types", () => {
    const p = new TranscriptParser({ sessionId: "s1" });
    p.addOversized('{"type":"api-request-blob","sessionId":"s1","message":{', "}}", 20_000_000);
    expect(p.result().events).toHaveLength(0);
    expect(p.result().omittedLines).toBe(1);
  });
});
