import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readLines } from "@/lib/claude/lines";
import type { ToolCallEvent } from "@/lib/schema";

const root = mkdtempSync(path.join(os.tmpdir(), "agent-dashboard-incr-"));
const ID = "11111111-2222-4333-8444-555555555555";
const file = path.join(root, "projects", "-home-dev-demo", `${ID}.jsonl`);

const ts = (s: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
const base = (s: number) => ({ sessionId: ID, cwd: "/home/dev/demo", timestamp: ts(s) });
const prompt = (n: number) =>
  JSON.stringify({ type: "user", uuid: `u${n}`, ...base(n), message: { role: "user", content: `prompt ${n}` } }) + "\n";
const toolUse = (id: string, s: number) =>
  JSON.stringify({
    type: "assistant",
    uuid: `a-${id}`,
    ...base(s),
    message: { id: `m-${id}`, role: "assistant", model: "m", content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] },
  }) + "\n";
const toolResult = (id: string, s: number) =>
  JSON.stringify({
    type: "user",
    uuid: `r-${id}`,
    ...base(s),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "done" }] },
  }) + "\n";

// The store reads its folders from the environment at call time.
let store: typeof import("@/lib/claude/store");
beforeAll(async () => {
  process.env.CLAUDE_PROJECTS_DIR = path.join(root, "projects");
  process.env.AGENT_DASHBOARD_HOME = path.join(root, "home");
  mkdirSync(path.dirname(file), { recursive: true });
  store = await import("@/lib/claude/store");
});

const prompts = async () =>
  (await store.getSession(ID))!.events.filter((e) => e.kind === "user_prompt").map((e) => (e as { text: string }).text);

describe("readLines from an offset", () => {
  it("reports line ends and an unterminated last line", async () => {
    const f = path.join(root, "lines.txt");
    writeFileSync(f, "aa\nbbb\ncc");
    const out = [];
    for await (const l of readLines(f, 1 << 20, 3)) out.push(l);
    expect(out.map((l) => [l.offset, l.end, l.terminated])).toEqual([
      [3, 7, true],
      [7, 9, false],
    ]);
  });
});

describe("growing transcripts", () => {
  it("continues where the last parse stopped and completes pending tool calls", async () => {
    writeFileSync(file, prompt(1) + toolUse("t1", 2));
    expect(await prompts()).toEqual(["prompt 1"]);
    const call = () => (store.getSession(ID) as Promise<{ events: ToolCallEvent[] }>).then((s) => s.events.find((e) => e.kind === "tool_call")!);
    expect((await call()).completedAt).toBeUndefined();

    appendFileSync(file, toolResult("t1", 3) + prompt(4));
    expect(await prompts()).toEqual(["prompt 1", "prompt 4"]);
    expect((await call()).output).toBe("done");
    expect((await store.listSessions()).find((s) => s.id === ID)?.userPromptCount).toBe(2);
  });

  it("waits for a line that is still being written", async () => {
    const line = prompt(5);
    appendFileSync(file, line.slice(0, 20));
    expect(await prompts()).toEqual(["prompt 1", "prompt 4"]);
    appendFileSync(file, line.slice(20));
    expect(await prompts()).toEqual(["prompt 1", "prompt 4", "prompt 5"]);
  });

  it("starts over when the file is rewritten", async () => {
    writeFileSync(file, prompt(7) + prompt(8) + prompt(9) + prompt(10));
    expect(await prompts()).toEqual(["prompt 7", "prompt 8", "prompt 9", "prompt 10"]);
  });

  it("parses each change once, even with concurrent requests", async () => {
    appendFileSync(file, prompt(11));
    const all = await Promise.all([store.getSession(ID), store.getSession(ID), store.getSession(ID)]);
    expect(all[0]!.events).toBe(all[1]!.events);
    expect(all[1]!.events).toBe(all[2]!.events);
  });
});
