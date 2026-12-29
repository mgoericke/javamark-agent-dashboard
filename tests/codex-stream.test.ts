import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/sessions/[id]/text/route";
import { loadFullText } from "@/lib/claude/fulltext";
import { MASK, maskTextChunks } from "@/lib/secrets";

const sessionId = "codex-stream";
const row = (payload: unknown, type = "response_item") =>
  JSON.stringify({ timestamp: "2026-01-01T10:00:00Z", type, payload }) + "\n";
const header = row({ id: "stream" }, "session_meta");
const eventId = "main:" + Buffer.byteLength(header);
const request = { sessionId, eventId, field: "output" } as const;
const start = row({ type: "function_call", call_id: "run", name: "exec_command", arguments: '{"cmd":"cat log"}' });
const result = (call_id: string, output: string) => row({ type: "function_call_output", call_id, output });
const terminal = "Process exited with code 0\nOutput:\n";
const running = "Process running with session ID 45\nOutput:\n";
const log = "log\n".repeat(40_000);
const token = "ghp_" + "a".repeat(36);
const expected = terminal + log + "ghp_" + MASK + "\n" + log + "finished";
const get = (query: string) => GET(
  new Request(`http://localhost/api/sessions/${sessionId}/text?event=${eventId}&field=output&${query}`),
  { params: Promise.resolve({ id: sessionId }) },
);
let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "codex-stream-"));
  file = path.join(dir, "rollout-stream.jsonl");
  vi.stubEnv("CODEX_SESSIONS_DIR", dir);
  vi.stubEnv("AGENT_DASHBOARD_CODEX", "1");
  vi.stubEnv("AGENT_DASHBOARD_MASK_SECRETS", "1");
});

function writePolls() {
  const poll = (call_id: string) => row({ type: "function_call", call_id, name: "write_stdin", arguments: '{"session_id":45}' });
  writeFileSync(file, header + start +
    result("run", running + log + token.slice(0, 17)) +
    poll("poll") + result("poll", running + token.slice(17) + "\n" + log) +
    poll("done") + result("done", terminal + "finished"));
}

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("streams a large command result spanning several polls in order with one exit header", async () => {
  writePolls();
  const output = await loadFullText(request);
  expect(output.status).toBe("stream");
  if (output.status !== "stream") return;
  const parts = await Array.fromAsync(output.chunks);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.join("")).toBe(terminal + log + token + "\n" + log + "finished");
});

it("replaces a previously downloaded abbreviated result when a full command result arrives", async () => {
  writeFileSync(file, header + start + result("run", terminal + "abbreviated"));
  expect(await loadFullText(request)).toEqual({ status: "ok", text: terminal + "abbreviated" });
  appendFileSync(file, row({ type: "item_completed", item: {
    type: "CommandExecution", id: "run", status: "completed", exit_code: 0, aggregated_output: "complete",
  } }, "event_msg"));
  expect(await loadFullText(request)).toEqual({ status: "ok", text: "complete" });
});

async function masked(...chunks: string[]) {
  async function* fragments() { yield* chunks; }
  return (await Array.fromAsync(maskTextChunks(fragments()))).join("");
}

it("masks a secret even when its value is split between long output fragments", async () => {
  const padding = "x".repeat(90_000);
  const output = await masked(
    padding + " " + token.slice(0, 17), token.slice(17) + "\nAPI_TOKEN=",
    "private-value\n-----BEGIN PRIVATE KEY-----\n", "key material\n-----END PRIVATE KEY-----\nfinished",
  );
  expect(output).toBe(padding + ` ghp_${MASK}\nAPI_TOKEN=${MASK}\n-----BEGIN PRIVATE KEY-----${MASK}\nfinished`);
});

it("masks complete credentials when choosing a boundary inside a long line", async () => {
  const padding = "w".repeat(32 * 1024 - token.length - 2);
  const block = " " + token + " " + padding;
  const output = await masked(block.repeat(3) + " " + token.slice(0, 15), token.slice(15) + " done");
  expect(output).toBe((" ghp_" + MASK + " " + padding).repeat(3) + " ghp_" + MASK + " done");
});

it("masks a single value longer than the streaming buffer through its delimiter", async () => {
  async function* fragments() {
    yield "API_TOKEN=" + "a1".repeat(145000) + "mark_private_tail";
    yield "more_private\nnext line\n";
  }
  let output = "";
  for await (const part of maskTextChunks(fragments())) output += part;
  expect(output).toBe("API_TOKEN=" + MASK + "\nnext line\n");
});

it("does not turn a token-like substring into a standalone token at a long-line boundary", async () => {
  const word = "a".repeat(90_000) + token + "a".repeat(32 * 1024 - token.length);
  expect(await masked(word, " done")).toBe(word + " done");
});

it("downloads masked output incrementally, including a token split between polls", async () => {
  writePolls();
  const response = await get("download=1");
  expect(response.headers.get("content-disposition")).toContain("attachment");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const parts: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.join("")).toBe(expected);
});

it("pages by masked character offset and counts the entire output across polls", async () => {
  writePolls();
  const offset = terminal.length + log.length - 4;
  const page = await get(`offset=${offset}&length=17`);
  expect(await page.json()).toEqual({ text: "log\nghp_" + MASK + "\n", offset, total: expected.length, done: false });
  const end = expected.length - 8;
  expect(await (await get(`offset=${end}`)).json()).toEqual({ text: "finished", offset: end, total: expected.length, done: true });
});
