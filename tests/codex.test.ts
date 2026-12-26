import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as openStream } from "@/app/api/stream/route";
import { GET as getDetail } from "@/app/api/sessions/[id]/route";
import { GET as getText } from "@/app/api/sessions/[id]/text/route";
import { loadFullText } from "@/lib/claude/fulltext";
import { sessionsFor } from "@/lib/claude/project-filter";
import { getSession, listSessions, transcriptFingerprints } from "@/lib/claude/store";
import { buildFlowGraph } from "@/lib/graph";
import { analyzeSession } from "@/lib/insights";
import { agentLabel, toolInputSummary, totalTokens } from "@/lib/format";
import { publish } from "@/lib/live/bus";
import { pulseOf } from "@/lib/pulse";
import { MASK } from "@/lib/secrets";
import { subagentNames } from "@/lib/subagent-names";

const id = "01951351-10b1-713a-9fd0-59510cc8a786";
const sessionId = `codex-${id}`;
let home: string;
let file: string;
const row = (s: number, type: string, payload: unknown) =>
  JSON.stringify({ timestamp: new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString(), type, payload }) + "\n";
const item = (s: number, payload: unknown) => row(s, "response_item", payload);
const event = (s: number, payload: unknown) => row(s, "event_msg", payload);
const completed = (s: number, item: unknown) => event(s, { type: "item_completed", item });
const msg = (s: number, role: string, text: string) =>
  item(s, { type: "message", role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] });
const call = (s: number, call_id: string, name: string, args: unknown) =>
  item(s, { type: "function_call", call_id, name, arguments: JSON.stringify(args) });
const result = (s: number, call_id: string, output: string) => item(s, { type: "function_call_output", call_id, output });
const header = row(0, "session_meta", { id, cwd: "/dev/shop", cli_version: "0.172.0", git: { branch: "fix" } });
const prompt = msg(1, "user", "Fix the tests");

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "codex-dashboard-"));
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("CODEX_SESSIONS_DIR", undefined);
  vi.stubEnv("AGENT_DASHBOARD_CODEX", "1");
  vi.stubEnv("CLAUDE_PROJECTS_DIR", path.join(home, "claude"));
  file = path.join(home, "sessions", "2026", "01", "01", `rollout-2026-01-01T10-00-00-${id}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("Codex rollouts", () => {
  const parentHeader = row(-172800, "session_meta", {
    id: "parent", cwd: "/dev/parent", cli_version: "0.160.0", git: { branch: "main" },
  });
  const forkSummary = {
    id: sessionId, cwd: "/dev/shop", gitBranch: "fix", agentVersion: "0.172.0",
    startedAt: "2026-01-01T10:00:00.000Z",
  };

  it.each([false, true])("keeps fork metadata and duration (copied events: %s)", async (copiedEvents) => {
    const history = copiedEvents ? msg(-172799, "user", "Parent prompt") : "";
    writeFileSync(file, header + parentHeader + history + prompt + msg(120, "assistant", "Fixed"));
    const expected = { ...forkSummary, endedAt: "2026-01-01T10:02:00.000Z", durationMs: 120000 };
    // Exercise the lightweight sidebar reader before the full replay reader.
    expect((await listSessions())[0]).toMatchObject(expected);
    expect((await sessionsFor("shop")).sessions).toHaveLength(1);
    expect((await sessionsFor("parent")).sessions).toHaveLength(0);
    const { summary, events } = (await getSession(sessionId))!;
    expect(summary).toMatchObject(expected);
    expect(events.find((e) => e.kind === "session_start")).toMatchObject({
      timestamp: forkSummary.startedAt, cwd: forkSummary.cwd,
      gitBranch: forkSummary.gitBranch, agentVersion: forkSummary.agentVersion,
    });
    if (copiedEvents) {
      expect(events).toContainEqual(expect.objectContaining({ kind: "user_prompt", text: "Parent prompt" }));
    }
  });

  it("does not fill missing fork metadata from its parent", async () => {
    writeFileSync(file, row(0, "session_meta", { id }) + parentHeader +
      row(-172799, "turn_context", { cwd: "/dev/parent" }) +
      row(1, "turn_context", { cwd: "/dev/shop" }) + prompt);
    expect((await getSession(sessionId))!.summary).toMatchObject({
      cwd: "/dev/shop", gitBranch: undefined, agentVersion: undefined,
    });
  });

  it("preserves the first header across incremental reads", async () => {
    writeFileSync(file, header + prompt);
    expect((await getSession(sessionId))!.summary).toMatchObject(forkSummary);
    appendFileSync(file, parentHeader + msg(120, "assistant", "Fixed"));
    expect((await getSession(sessionId))!.summary).toMatchObject({ ...forkSummary, durationMs: 120000 });
    expect((await listSessions())[0]).toMatchObject(forkSummary);
  });

  it("does not count copied turn durations as active time for the fork", async () => {
    writeFileSync(file, header + parentHeader +
      event(-172799, { type: "task_complete", duration_ms: 10800000 }) +
      prompt + msg(240, "assistant", "Fixed"));
    const { summary, events } = (await getSession(sessionId))!;
    expect(summary).toMatchObject({ ...forkSummary, durationMs: 240000, activeDurationMs: 1000 });
    expect(events).toContainEqual(expect.objectContaining({ kind: "system", subtype: "turn_duration", durationMs: 10800000 }));
  });

  it("excludes the first long idle gap from a fork's active time", async () => {
    writeFileSync(file, header + row(-60, "session_meta", { id: "original" }) + msg(-59, "user", "Old") +
      msg(600, "user", "Continue") + msg(610, "assistant", "Done"));
    expect((await getSession(sessionId))!.summary).toMatchObject({ durationMs: 610000, activeDurationMs: 10000 });
  });

  it("counts a final tool through its recorded completion", async () => {
    writeFileSync(file, header + prompt + call(2, "a", "exec_command", { cmd: "pytest" }) +
      result(302, "a", "Process exited with code 1\nOutput:\n1 failed, 4 passed in 300s"));
    const s = (await getSession(sessionId))!;
    expect(buildFlowGraph(s.events).durationMs).toBe(302000);
    expect(s.summary.durationMs).toBe(302000);
  });

  it("counts only new activity in a standalone fork while retaining parent events for replay", async () => {
    const usage = (s: number, input_tokens: number) =>
      event(s, { type: "token_count", info: { total_token_usage: { input_tokens } } });
    writeFileSync(file, header + parentHeader + msg(-15, "user", "Parent task") +
      call(-14, "old", "exec_command", { cmd: "pwd" }) + result(-12, "old", "/dev/parent") +
      usage(-10, 100) + prompt + usage(3, 120));
    const expected = { title: "Fix the tests", tokens: { input: 20 }, userPromptCount: 1, toolCallCount: 0 };
    expect((await listSessions())[0]).toMatchObject(expected);
    const fork = (await getSession(sessionId))!;
    expect(fork.summary).toMatchObject(expected);
    expect(fork.events).toContainEqual(expect.objectContaining({ kind: "user_prompt", text: "Parent task" }));
    expect(pulseOf({ ...fork, live: false })).toMatchObject({ tokens: 20, tokensPerMin: 4, callsPerMin: 0 });
    appendFileSync(file, usage(4, 120) + usage(5, 135));
    expect((await getSession(sessionId))!.summary.tokens.input).toBe(35);
    expect((await listSessions())[0].tokens.input).toBe(35);
  });

  it("does not count the parent's work twice when a child inherits history", async () => {
    const history = prompt + call(2, "shared", "exec_command", { cmd: "pytest" }) +
      result(3, "shared", "Process exited with code 0\n1 passed in 1.0s") +
      event(3, { type: "token_count", info: { total_token_usage: { input_tokens: 100, output_tokens: 10 } } });
    writeFileSync(file, header + history + call(4, "a", "spawn_agent", {}) + result(5, "a", '{"agent_id":"one"}'));
    const child = row(5, "session_meta", { id: "one", source: { subagent: { thread_spawn: { parent_thread_id: id } } } });
    writeFileSync(path.join(path.dirname(file), "rollout-child.jsonl"), child + header + history +
      event(6, { type: "token_count", info: { total_token_usage: { input_tokens: 120, output_tokens: 15 } } }));
    const { summary, events } = (await getSession(sessionId))!;
    expect(analyzeSession(events).tests.runs).toHaveLength(1);
    expect(totalTokens(summary.tokens)).toBe(135);
  });

  it("masks late command results and updates calls with masked inputs", async () => {
    vi.stubEnv("AGENT_DASHBOARD_MASK_SECRETS", "1");
    const marker = "sk-" + "a".repeat(32);
    const detail = async () => {
      const request = new Request("http://localhost/api/sessions/" + sessionId);
      const response = await getDetail(request, { params: Promise.resolve({ id: sessionId }) });
      expect(response.status).toBe(200);
      return response.text();
    };
    writeFileSync(file, header + prompt + call(2, "a", "exec_command", { cmd: "cat settings" }) +
      call(3, "b", "exec_command", { cmd: "echo " + marker }));
    expect(await detail()).not.toContain(marker);
    appendFileSync(file, result(4, "a", marker) + result(5, "b", "done"));
    const body = await detail();
    expect(body).not.toContain(marker);
    expect(JSON.parse(body).events).toContainEqual(expect.objectContaining({ toolUseId: "b", output: "done" }));
  });

  it("masks a known token in a derived filename in detail, list and Pulse", async () => {
    vi.stubEnv("AGENT_DASHBOARD_MASK_SECRETS", "1");
    const marker = "sk-" + "a".repeat(32);
    writeFileSync(file, header + prompt + call(2, "a", "exec_command", { cmd: "echo hello > " + marker + ".txt" }) +
      result(3, "a", "Process exited with code 0"));
    const s = (await getSession(sessionId))!;
    expect.soft(JSON.stringify(s.events)).not.toContain(marker);
    expect.soft(JSON.stringify(await listSessions())).not.toContain(marker);
    expect.soft(JSON.stringify(pulseOf(s))).not.toContain(marker);
  });

  it("announces only matching new rollouts immediately after opening a project stream", async () => {
    const request = new NextRequest("http://localhost/api/stream?project=shop", { signal: AbortSignal.timeout(1000) });
    const reader = (await openStream(request)).body!.pipeThrough(new TextDecoderStream()).getReader();
    try {
      expect((await reader.read()).value).toContain("event: hello");
      writeFileSync(path.join(path.dirname(file), "rollout-other.jsonl"), row(0, "session_meta", { id: "other", cwd: "/dev/blog" }));
      writeFileSync(file, header + prompt);
      publish({ type: "session-updated", sessionId: "codex-other" });
      publish({ type: "session-updated", sessionId });
      expect(await reader.read()).toMatchObject({ value: expect.stringContaining(`"sessionId":"${sessionId}"`) });
    } finally {
      await reader.cancel();
    }
  });

  it("masks Codex prompts and output in the sidebar, replay, Pulse and text API", async () => {
    vi.stubEnv("AGENT_DASHBOARD_MASK_SECRETS", "1");
    const secret = "sk-" + "a".repeat(32);
    writeFileSync(file, header + msg(1, "user", "Check " + secret) +
      call(2, "token", "exec_command", { cmd: "echo " + secret }) + result(3, "token", secret));
    const session = (await getSession(sessionId))!;
    expect((await listSessions())[0].title).toBe("Check sk-" + MASK);
    expect(JSON.stringify(session.events)).not.toContain(secret);
    const pulse = pulseOf(session);
    expect(pulse.source).toBe("codex");
    expect(JSON.stringify(pulse)).not.toContain(secret);
    const tool = session.events.find((e) => e.kind === "tool_call")!;
    const request = new Request(`http://localhost/api/sessions/${sessionId}/text?event=${tool.id}&field=output`);
    const response = await getText(request, { params: Promise.resolve({ id: sessionId }) });
    expect(await response.json()).toMatchObject({ text: "sk-" + MASK });
  });

  it("uses the shell working directory and skips failed shell writes", async () => {
    writeFileSync(file, header + prompt +
      call(2, "write", "exec_command", { cmd: "echo hello > a.txt", workdir: "src" }) +
      result(3, "write", "Process exited with code 0") +
      completed(4, {
        type: "CommandExecution", id: "copy", status: "completed", cwd: "/dev/shop/src",
        command: ["/bin/zsh", "-lc", "cp a.txt b.txt"], exit_code: 0,
      }) +
      completed(5, { type: "CommandExecution", id: "fail", status: "failed", command: ["rm", "c.txt"], exit_code: 1 }));
    const { events, summary } = (await getSession(sessionId))!;
    expect(summary.filesChanged).toEqual(["/dev/shop/src/a.txt", "/dev/shop/src/b.txt"]);
    expect(events.filter((e) => e.kind === "file_change").every((e) => e.via === "shell")).toBe(true);
    const copy = events.filter((e) => e.kind === "tool_call").find((e) => e.toolUseId === "copy");
    expect(toolInputSummary(copy?.input)).toBe("cp a.txt b.txt");
  });

  it("recognizes tests inside a completed Codex command", async () => {
    vi.stubEnv("AGENT_DASHBOARD_MAX_TEXT_KB", "1");
    const output = "1 failed, 4 passed in 1.2s\n" + "x".repeat(2000);
    writeFileSync(file, header + prompt + completed(4, {
      type: "CommandExecution", id: "exec-test", command: ["/bin/zsh", "-lc", "pytest -q"],
      status: "failed", exit_code: 1, duration: { secs: 1, nanos: 250000000 },
      aggregated_output: output,
    }));
    const { events, summary } = (await getSession(sessionId))!;
    expect(summary.toolUsage.exec_command).toMatchObject({ count: 1, errors: 1, totalDurationMs: 1250 });
    expect(analyzeSession(events).tests.last).toMatchObject({ runner: "pytest", status: "fail", passed: 4, failed: 1 });
    const test = events.find((e) => e.kind === "tool_call")!;
    expect(test).toMatchObject({ timestamp: "2026-01-01T10:00:02.750Z", completedAt: "2026-01-01T10:00:04.000Z", truncated: true });
    expect(await loadFullText({ sessionId, eventId: test.id, field: "output" })).toEqual({ status: "ok", text: output });
  });

  it("shows files from completed Codex changes", async () => {
    writeFileSync(file, header + prompt + completed(4, {
      type: "FileChange", id: "exec-edit", status: "completed",
      changes: {
        "/dev/shop/a": { type: "add", content: "hello\n" },
        "b": { type: "update", unified_diff: "@@ -1 +1 @@\n-old\n+new\n", move_path: "c" },
        "d": { type: "delete" },
      },
    }) + completed(5, { type: "FileChange", id: "exec-bad", status: "failed", changes: { "e": { type: "delete" } } }));
    const { events, summary } = (await getSession(sessionId))!;
    expect(summary.filesChanged).toEqual(["/dev/shop/a", "/dev/shop/c", "/dev/shop/d"]);
    expect(summary.toolUsage.apply_patch).toMatchObject({ count: 2, errors: 1 });
    expect(events.filter((e) => e.kind === "file_change")).toMatchObject([
      { operation: "create", linesAdded: 1, diff: "+hello" },
      { operation: "edit", linesAdded: 1, linesRemoved: 1, diff: "@@ -1 +1 @@\n-old\n+new" },
      { operation: "delete" },
    ]);
  });

  it("keeps nested commands distinct from exec and ignores mirrored tool IDs across appends", async () => {
    const command = {
      type: "CommandExecution", id: "exec-inner", command: ["zsh", "-lc", "npm test"], status: "completed",
      exit_code: 0, aggregated_output: "Tests  8 passed (8)",
    };
    writeFileSync(file, header + prompt +
      item(2, { type: "custom_tool_call", name: "exec", call_id: "wrapper", input: "runTests()" }) +
      completed(3, command) +
      item(4, { type: "custom_tool_call_output", call_id: "wrapper", output: [
        { type: "input_text", text: "Script completed" }, { type: "input_text", text: "Tests  8 passed (8)" },
      ] }) + call(5, "direct", "exec_command", { cmd: "npm test" }) + result(6, "direct", "Tests  8 passed (8)"));
    expect((await getSession(sessionId))!.summary.toolCallCount).toBe(3);
    appendFileSync(file, completed(7, command) + completed(8, { ...command, id: "direct" }));
    const { events, summary } = (await getSession(sessionId))!;
    expect(summary.toolCallCount).toBe(3);
    expect(events.find((e) => e.kind === "tool_call" && e.name === "exec")).toMatchObject({
      output: "Script completed\nTests  8 passed (8)",
    });
    expect(analyzeSession(events).tests.runs.map((r) => r.status)).toEqual(["pass", "pass"]);
  });

  it("lists projects, ignores injected context and counts mirrored messages and token snapshots once", async () => {
    const usage = { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10, reasoning_output_tokens: 6 };
    const snapshot = event(2, { type: "token_count", info: { total_token_usage: usage, last_token_usage: usage } });
    writeFileSync(file, header +
      msg(0, "developer", "Rules") + msg(0, "user", "# AGENTS.md instructions for /dev/shop") +
      msg(0, "user", "<environment_context>...</environment_context>") +
      row(1, "turn_context", { model: "gpt-5.4" }) + prompt + event(1, { type: "user_message", message: "Fix the tests" }) +
      item(2, { type: "reasoning", summary: [{ type: "summary_text", text: "Check tests" }], encrypted_content: "private" }) +
      row(2, "token_usage_record", { usage, thread_token_usage: usage }) + snapshot + snapshot +
      "invalid\n" + event(3, { type: "agent_message", message: "Fixed" }) + msg(3, "assistant", "Fixed") +
      event(4, { type: "token_count", info: { total_token_usage: { ...usage, input_tokens: 150, output_tokens: 20 } } }) +
      event(4, { type: "task_complete", duration_ms: 3000, last_agent_message: "Fixed" }));
    const { sessions } = await sessionsFor("shop");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: sessionId, title: "Fix the tests", cwd: "/dev/shop", gitBranch: "fix", agentVersion: "0.172.0",
      source: "codex", durationMs: 4000, userPromptCount: 1, assistantMessageCount: 1, models: ["gpt-5.4"], activeDurationMs: 4000,
      tokens: { input: 110, cacheRead: 40, cacheCreation: 0, output: 20, thinking: 6 },
    });
    expect(totalTokens(sessions[0].tokens)).toBe(170);
    expect(agentLabel(sessions[0].source)).toBe("Codex");
    const { events } = (await getSession(sessionId))!;
    expect(events.every((e) => e.source === "codex" && e.sessionId === sessionId)).toBe(true);
    expect(events.find((e) => e.kind === "thinking")?.text).toBe("Check tests");
    expect(events).toContainEqual(expect.objectContaining({ kind: "system", subtype: "turn_duration", durationMs: 3000 }));
    expect(buildFlowGraph(events).turns).toBe(1);
    expect(analyzeSession(events).end.status).toBe("completed");
  });

  it("tails incomplete lines, matches out-of-order results and detects test failures", async () => {
    const done = result(7, "a", "Chunk ID: f00\nProcess exited with code 1\nOutput:\n1 failed, 4 passed in 0.1s");
    writeFileSync(file, header + prompt + call(2, "a", "exec_command", { cmd: "pytest -q" }) +
      call(3, "b", "shell", { command: ["bash", "-lc", "pwd"] }) +
      result(4, "b", JSON.stringify({ output: "/dev/shop", metadata: { exit_code: 0 } })) + done.slice(0, 30));
    const fp = (await transcriptFingerprints()).get(sessionId);
    expect(fp).toBeDefined();
    const before = (await getSession(sessionId))!;
    expect(before.live).toBe(true);
    expect(analyzeSession(before.events).tests.last).toBeUndefined();
    appendFileSync(file, done.slice(30) + event(8, { type: "turn_aborted", reason: "interrupted" }));
    expect((await transcriptFingerprints()).get(sessionId)).not.toBe(fp);
    const { events, summary } = (await getSession(sessionId))!;
    expect(summary.toolCallCount).toBe(2);
    expect(summary.toolUsage.exec_command).toMatchObject({ errors: 1, totalDurationMs: 5000 });
    expect(events.filter((e) => e.kind === "tool_call")[1].output).toBe("/dev/shop");
    expect(analyzeSession(events).tests.last).toMatchObject({ status: "fail", runner: "pytest" });
    expect(analyzeSession(events).end.status).toBe("interrupted");
    expect(buildFlowGraph(events).nodes.some((n) => n.label === "Tests")).toBe(true);
  });

  it("keeps diffs only for successful patches, even with capped input, and reloads original fields", async () => {
    vi.stubEnv("AGENT_DASHBOARD_MAX_TEXT_KB", "1");
    const long = "x".repeat(3000);
    const patch = `*** Begin Patch\n*** Add File: a\n+${long}\n*** Update File: b\n@@\n-old\n+new\n*** Delete File: c\n*** End Patch`;
    writeFileSync(file, header + prompt +
      item(2, { type: "custom_tool_call", name: "apply_patch", call_id: "p", input: patch }) +
      item(3, { type: "custom_tool_call_output", call_id: "p", output: "Success. Updated the following files:\nA a\nM b\nD c" }) +
      call(4, "p2", "apply_patch", { input: "*** Begin Patch\n*** Delete File: d\n*** End Patch" }) +
      result(5, "p2", "apply_patch verification failed: " + long) + msg(6, "assistant", long));
    expect((await listSessions())[0].filesChanged).toEqual(["/dev/shop/a", "/dev/shop/b", "/dev/shop/c"]);
    const { events } = (await getSession(sessionId))!;
    const changes = events.filter((e) => e.kind === "file_change");
    expect(changes.map((e) => e.operation)).toEqual(["create", "edit", "delete"]);
    expect(changes[1]).toMatchObject({ linesAdded: 1, linesRemoved: 1, diff: "@@\n-old\n+new" });
    const [a, b] = events.filter((e) => e.kind === "tool_call");
    expect(a.truncated && b.isError).toBe(true);
    expect(await loadFullText({ sessionId, eventId: a.id, field: "input" })).toEqual({ status: "ok", text: JSON.stringify({ input: patch }, null, 2) });
    expect(await loadFullText({ sessionId, eventId: b.id, field: "output" })).toEqual({ status: "ok", text: "apply_patch verification failed: " + long });
    expect(await loadFullText({ sessionId, eventId: events.at(-1)!.id, field: "text" })).toEqual({ status: "ok", text: long });
  });

  it("marks oversized results as complete and locates their raw line", async () => {
    vi.stubEnv("AGENT_DASHBOARD_MAX_LINE_MB", "0.001");
    const prefix = header + prompt + call(2, "large", "exec_command", { cmd: "ls" });
    const output = result(3, "large", "x".repeat(100_000));
    writeFileSync(file, prefix + output);
    const { events, summary } = (await getSession(sessionId))!;
    const tool = events.find((e) => e.kind === "tool_call")!;
    expect(summary.omittedLines).toBe(1);
    expect(tool).toMatchObject({ durationMs: 1000, omittedField: "output", truncated: true });
    expect(await loadFullText({ sessionId, eventId: tool.id, field: "output" })).toEqual({
      status: "oversized", file, offset: Buffer.byteLength(prefix), bytes: Buffer.byteLength(output) - 1,
    });
  });

  it("links child sessions by id when the second agent reports first", async () => {
    writeFileSync(file, header + prompt +
      call(2, "one", "spawn_agent", { agent_type: "explorer" }) +
      call(3, "two", "spawn_agent", { agent_type: "reviewer" }) +
      result(4, "two", JSON.stringify({ agent_id: "second" })) +
      result(5, "one", JSON.stringify({ agent_id: "first" })));
    writeFileSync(path.join(path.dirname(file), "rollout-second.jsonl"),
      row(4, "session_meta", { id: "second", source: { subagent: { thread_spawn: { parent_thread_id: id } } } }) +
      call(5, "read", "exec_command", { cmd: "ls" }));
    const session = (await getSession(sessionId))!;
    expect(subagentNames(session.events).get("second")?.name).toBe("reviewer");
    expect(buildFlowGraph(session.events).nodes.find((n) => n.label === "exec_command")?.parent).toBe("subagent:two");
    expect(pulseOf(session).beats.filter((b) => b.kind === "tool").map((b) => b.label)).toEqual(["exec_command"]);
  });

  it("groups child rollouts under the parent and refreshes when a child changes", async () => {
    writeFileSync(file, header + prompt + call(2, "spawn", "spawn_agent", { agent_type: "explorer", message: "Inspect" }) +
      result(4, "spawn", JSON.stringify({ agent_id: "child" })));
    const child = path.join(path.dirname(file), "rollout-child.jsonl");
    writeFileSync(child, row(3, "session_meta", { id: "child", source: { subagent: { thread_spawn: { parent_thread_id: id } } } }) +
      msg(3, "user", "Inspect") + call(4, "run", "exec_command", { cmd: "ls" }));
    expect(await listSessions()).toHaveLength(1);
    const fp = (await transcriptFingerprints()).get(sessionId);
    appendFileSync(child, result(5, "run", "demo"));
    expect((await transcriptFingerprints()).get(sessionId)).not.toBe(fp);
    const { summary, events } = (await getSession(sessionId))!;
    expect(summary).toMatchObject({ subagentCount: 1, userPromptCount: 1, toolCallCount: 2 });
    expect(buildFlowGraph(events).nodes.find((n) => n.label === "exec_command")?.parent).toBe("subagent:spawn");
    const run = events.find((e) => e.kind === "tool_call" && e.agentId)!;
    expect(await loadFullText({ sessionId, agentId: run.agentId, eventId: run.id, field: "output" })).toEqual({ status: "ok", text: "demo" });
  });

  it("respects directory overrides and opt-out, skips unrelated files and cannot follow supplied paths", async () => {
    vi.stubEnv("CODEX_SESSIONS_DIR", home);
    writeFileSync(path.join(home, "rollout-example.jsonl"), header + prompt);
    writeFileSync(path.join(home, "rollout-invalid.jsonl"), "{");
    writeFileSync(path.join(home, "history.jsonl"), row(0, "session_meta", { id: "other" }));
    expect(await listSessions()).toHaveLength(1);
    expect(await getSession("codex-../history")).toBeUndefined();
    const request = { sessionId, eventId: `main:${Buffer.byteLength(header)}`, field: "text" } as const;
    expect(await loadFullText(request)).toEqual({ status: "ok", text: "Fix the tests" });
    writeFileSync(file, header + msg(1, "user", "Other folder"));
    vi.stubEnv("CODEX_SESSIONS_DIR", undefined);
    expect(await loadFullText(request)).toEqual({ status: "ok", text: "Other folder" });
    vi.stubEnv("AGENT_DASHBOARD_CODEX", "0");
    expect(await listSessions()).toEqual([]);
    expect(await getSession(sessionId)).toBeUndefined();
    expect(await loadFullText(request)).toEqual({ status: "not_found" });
    expect((await transcriptFingerprints()).size).toBe(0);
  });
});
