import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as getDetail } from "@/app/api/sessions/[id]/route";
import { GET as getText } from "@/app/api/sessions/[id]/text/route";
import { listSessions, transcriptFingerprints } from "@/lib/claude/store";
import { summaryIndex } from "@/lib/live/store";
import type { ParsedSession } from "@/lib/schema";
import { MASK } from "@/lib/secrets";

const id = "codex-demo";
const url = "http://localhost/api/sessions/" + id;
const context = { params: Promise.resolve({ id }) };
const row = (type: string, payload: unknown) =>
  JSON.stringify({ timestamp: "2026-01-01T10:00:00Z", type, payload }) + "\n";
const header = row("session_meta", { id: "demo", cwd: "/dev/shop" });
let home: string;
let file: string;

// Keep a handle to seed an existing index without a second, file-backed connection.
const sqlite = await vi.hoisted(async () => {
  const { DatabaseSync } = await vi.importActual<typeof import("node:sqlite")>("node:sqlite");
  return new DatabaseSync(":memory:");
});
vi.mock("node:sqlite", () => ({ DatabaseSync: function () { return sqlite; } }));
afterAll(() => sqlite.close());

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "codex-api-"));
  file = path.join(home, "rollout-demo.jsonl");
  vi.stubEnv("CODEX_SESSIONS_DIR", home);
  vi.stubEnv("CLAUDE_PROJECTS_DIR", path.join(home, "claude"));
  vi.stubEnv("AGENT_DASHBOARD_CODEX", "1");
  vi.stubEnv("AGENT_DASHBOARD_OPENCODE", "0");
  vi.stubEnv("AGENT_DASHBOARD_MASK_SECRETS", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it.each(["", '"'])("masks both sides of a JetBrains .env edit in detail and full input (quotes %j)", async (quote) => {
  const args = { pathInProject: ".env", oldText: "API_TOKEN=oldprivate", newText: "API_TOKEN=" + quote + "veryprivate" + quote };
  const newText = "API_TOKEN=" + quote + MASK + quote;
  writeFileSync(file, header + row("response_item", {
    type: "function_call", call_id: "edit", name: "mcp__jetbrains__replace_text_in_file", arguments: JSON.stringify(args),
  }) + row("response_item", { type: "function_call_output", call_id: "edit", output: "ok" }));
  const detail = await getDetail(new Request(url), context);
  expect(detail.status).toBe(200);
  const { events }: ParsedSession = await detail.json();
  expect(JSON.stringify(events)).not.toContain("private");
  expect(events.find((e) => e.kind === "file_change")?.diff).toBe(`-API_TOKEN=${MASK}\n+${newText}`);
  const call = events.find((e) => e.kind === "tool_call")!;
  const query = new URLSearchParams({ event: call.id, field: "input", download: "1" });
  const input = await getText(new Request(url + "/text?" + query), context);
  expect(input.status).toBe(200);
  expect(await input.json()).toMatchObject({ oldText: "API_TOKEN=" + MASK, newText });
});

it("rebuilds v0.13.0 sidebar summaries for unchanged rollouts", async () => {
  const prefix = "A".repeat(430);
  writeFileSync(file, header + row("event_msg", { type: "user_message", message: prefix + "x" }) +
    row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: prefix + "y" }] }));
  const fingerprint = (await transcriptFingerprints()).get(id)!;
  summaryIndex.put(file, fingerprint, JSON.stringify({ id, title: prefix, filesChanged: [], userPromptCount: 1 }));
  sqlite.prepare("UPDATE session_index SET version = 10 WHERE file = ?").run(file);
  expect((await listSessions()).find((s) => s.id === id)?.userPromptCount).toBe(2);
  expect(JSON.parse(summaryIndex.get(file, fingerprint)!).userPromptCount).toBe(2);
});
