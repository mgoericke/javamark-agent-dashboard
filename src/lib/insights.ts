/**
 * Agent Health: heuristics that point at where a session went wrong.
 *
 * - Possible loops: the agent repeats the same tool call with the same input
 *   without anything changing in between.
 * - Idle gaps: stretches where nothing happened (waiting for the user, a silent
 *   model, or a long-running tool).
 * - Session end: how the session ended, as far as the log tells.
 * - Test runs: red/green test runs and claims they don't back (see test-runs.ts).
 *
 * Everything works on the shared event schema, so all agent
 * sessions are treated alike.
 */
import type { SessionEvent, ToolCallEvent } from "./schema";
import { detectTestRuns, type TestInsights } from "./test-runs";

/** A repeated identical call counts as a possible loop from this many calls on… */
export const LOOP_MIN_REPEATS = 3;
/** …or from this many calls in a row (no other tool call of the same agent in between). */
export const LOOP_MIN_CONSECUTIVE = 2;
/** Pauses at least this long are shown as idle gaps. */
export const IDLE_MIN_MS = 2 * 60_000;

export interface LoopGroup {
  /** Stable id of the group (first call's tool_use id). */
  id: string;
  tool: string;
  agentId?: string;
  /** Short, readable form of the repeated input. */
  input: unknown;
  /** Calls in the longest run of identical calls without a file change in between. */
  count: number;
  /** Tool calls that belong to the run, in order. */
  eventIds: string[];
  toolUseIds: string[];
  /** Ms since session start when the run reached the loop threshold. */
  detectedAt: number;
  /** How many of these calls failed. */
  errors: number;
}

export type IdleKind = "user" | "model" | "tool";

export interface IdleGap {
  kind: IdleKind;
  /** Event right after the pause (for tool gaps: the tool call itself). */
  beforeEventId: string;
  /** ISO timestamps. */
  start: string;
  end: string;
  durationMs: number;
  /** Tool gaps: name of the tool that ran that long. */
  tool?: string;
}

export type SessionEndStatus =
  | "running"
  | "completed"
  | "interrupted"
  | "error"
  | "cut-off"
  | "unanswered"
  | "unknown";

export interface SessionEnd {
  status: SessionEndStatus;
  /** One line for the UI. */
  label: string;
  detail?: string;
  /** Event the verdict is based on. */
  eventId?: string;
}

export interface SessionInsights {
  loops: LoopGroup[];
  gaps: IdleGap[];
  end: SessionEnd;
  /** Sum of all idle gaps. */
  idleMs: number;
  tests: TestInsights;
}

/** JSON with sorted keys, so `{a,b}` and `{b,a}` compare equal. */
export function stableKey(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v,
  ) ?? "undefined";
}

/** Claude Code writes these as user text when the user hits Esc. */
export const INTERRUPT_TEXT = /^\[Request interrupted by user[^\]]*\]/;

/** Calls that only spawn subagents: their prompts differ, repeats are intentional. */
const IGNORED_TOOLS = new Set(["Task", "Agent", "task", "subagent", "TodoWrite", "todowrite"]);

export function detectLoops(events: SessionEvent[]): LoopGroup[] {
  const start = events.length ? Date.parse(events[0].timestamp) : 0;
  interface Run {
    calls: ToolCallEvent[];
    /** Per-agent tool call number of the last call in the run. */
    lastSeq: number;
    consecutive: number;
  }
  const runs = new Map<string, Run>();
  const seqByAgent = new Map<string, number>();
  const flagged = new Map<string, LoopGroup>();

  const flag = (key: string, run: Run, t: number) => {
    const calls = run.calls;
    const prev = flagged.get(key);
    if (prev && prev.count >= calls.length) return;
    flagged.set(key, {
      id: calls[0].toolUseId,
      tool: calls[0].name,
      agentId: calls[0].agentId,
      input: calls[0].input,
      count: calls.length,
      eventIds: calls.map((c) => c.id),
      toolUseIds: calls.map((c) => c.toolUseId),
      detectedAt: prev && prev.toolUseIds[0] === calls[0].toolUseId ? prev.detectedAt : t,
      errors: calls.filter((c) => c.isError).length,
    });
  };

  for (const e of events) {
    // Anything that changes the workspace makes a repeated read or test run legitimate.
    if (e.kind === "file_change") {
      // A command that writes a file (`npm run check > out.txt`) does not reset its own count.
      const own = e.via === "shell" ? [...runs].filter(([, r]) => r.calls.some((c) => c.toolUseId === e.toolUseId)) : [];
      runs.clear();
      for (const [key, r] of own) runs.set(key, r);
      continue;
    }
    if (e.kind !== "tool_call" || IGNORED_TOOLS.has(e.name)) continue;
    const agent = e.agentId ?? "";
    const seq = (seqByAgent.get(agent) ?? 0) + 1;
    seqByAgent.set(agent, seq);
    const key = `${agent}\u0000${e.name}\u0000${stableKey(e.input)}`;
    const t = Date.parse(e.timestamp) - start;
    let run = runs.get(key);
    if (!run) {
      run = { calls: [], lastSeq: -1, consecutive: 0 };
      runs.set(key, run);
    }
    run.consecutive = run.lastSeq === seq - 1 ? run.consecutive + 1 : 1;
    run.lastSeq = seq;
    run.calls.push(e);
    if (run.calls.length >= LOOP_MIN_REPEATS || run.consecutive >= LOOP_MIN_CONSECUTIVE) flag(key, run, t);
  }
  return [...flagged.values()].sort((a, b) => a.detectedAt - b.detectedAt);
}

/** Events that show the agent or the user doing something (token bookkeeping excluded). */
const isActivity = (e: SessionEvent) => e.kind !== "token_usage" && e.kind !== "session_start";

export function detectIdleGaps(events: SessionEvent[], minMs = IDLE_MIN_MS): IdleGap[] {
  const gaps: IdleGap[] = [];
  let busyUntil = Number.NaN;
  let busyIso = "";
  for (const e of events) {
    // A Codex fork can replay older events before its own start. Measure
    // the wait for its first prompt from the new session's header.
    if (e.kind === "session_start" && e.source === "codex") {
      busyUntil = Date.parse(e.timestamp);
      busyIso = e.timestamp;
      continue;
    }
    if (!isActivity(e)) continue;
    const t = Date.parse(e.timestamp);
    if (!Number.isFinite(t)) continue;
    if (Number.isFinite(busyUntil) && t - busyUntil >= minMs) {
      const isPrompt = e.kind === "user_prompt" && !e.agentId;
      gaps.push({
        kind: isPrompt ? "user" : "model",
        beforeEventId: e.id,
        start: busyIso,
        end: e.timestamp,
        durationMs: t - busyUntil,
      });
    }
    let until = t;
    let untilIso = e.timestamp;
    if (e.kind === "tool_call" && e.durationMs !== undefined && e.durationMs >= minMs) {
      gaps.push({
        kind: "tool",
        beforeEventId: e.id,
        start: e.timestamp,
        end: e.completedAt ?? new Date(t + e.durationMs).toISOString(),
        durationMs: e.durationMs,
        tool: e.name,
      });
    }
    if (e.kind === "tool_call") {
      const done = e.completedAt ? Date.parse(e.completedAt) : e.durationMs !== undefined ? t + e.durationMs : t;
      if (done > until) {
        until = done;
        untilIso = e.completedAt ?? new Date(done).toISOString();
      }
    }
    if (!Number.isFinite(busyUntil) || until > busyUntil) {
      busyUntil = until;
      busyIso = untilIso;
    }
  }
  return gaps;
}

/** A command left running in the background (a dev server) no longer keeps the agent waiting. */
export const isBlocking = (e: ToolCallEvent) => e.output === undefined && e.partialOutput === undefined;

const ABORTED = /abort|cancel/i;

export function detectSessionEnd(events: SessionEvent[], live = false): SessionEnd {
  // Only the main agent decides how the session ended; subagents end inside it.
  const main = events.filter((e) => !e.agentId && isActivity(e));
  const pending = main.filter((e): e is ToolCallEvent => e.kind === "tool_call" && isBlocking(e));
  if (live) {
    const tool = pending.at(-1);
    return tool
      ? { status: "running", label: "Running", detail: `Waiting for ${tool.name}`, eventId: tool.id }
      : { status: "running", label: "Running", detail: "Session is active right now" };
  }
  // System lines that say nothing about the outcome.
  const quiet = new Set(["turn_duration", "informational", "local_command", "compact_boundary", "task-notification"]);
  const isQuiet = (e: SessionEvent) => e.kind === "system" && (quiet.has(e.subtype) || e.subtype.startsWith("hook:"));
  const lastIndex = main.findLastIndex((e) => !isQuiet(e));
  const last = main[lastIndex];
  if (!last) return { status: "unknown", label: "Unknown", detail: "No activity in the log" };
  // Live hooks report when the agent finished its reply, even before the transcript has it.
  const stopped = main
    .slice(lastIndex + 1)
    .some((e) => e.kind === "system" && (e.subtype === "hook:Stop" || e.subtype === "hook:SessionEnd"));

  if (last.kind === "system" && last.subtype === "interrupted") {
    return { status: "interrupted", label: "Interrupted", detail: "Stopped by the user", eventId: last.id };
  }
  if (last.kind === "user_prompt" && INTERRUPT_TEXT.test(last.text)) {
    return { status: "interrupted", label: "Interrupted", detail: "Stopped by the user", eventId: last.id };
  }
  if (last.kind === "system" && last.subtype === "api_error") {
    if (last.text && ABORTED.test(last.text)) {
      return { status: "interrupted", label: "Interrupted", detail: last.text.slice(0, 160), eventId: last.id };
    }
    return { status: "error", label: "Ended with an error", detail: last.text?.slice(0, 160) || "API error", eventId: last.id };
  }
  if (last.kind === "tool_call" && last.output === undefined) {
    return { status: "cut-off", label: "Cut off", detail: `Log ends while ${last.name} was still running`, eventId: last.id };
  }
  if (stopped && last.kind !== "user_prompt") {
    return { status: "completed", label: "Completed", detail: "Agent reported that it finished", eventId: last.id };
  }
  if (last.kind === "tool_call" && last.isError) {
    return { status: "error", label: "Ended with an error", detail: `Last ${last.name} call failed`, eventId: last.id };
  }
  if (last.kind === "tool_call" || last.kind === "file_change" || last.kind === "thinking" || last.kind === "subagent") {
    return { status: "cut-off", label: "Cut off", detail: "Log ends before the agent replied", eventId: last.id };
  }
  if (last.kind === "user_prompt") {
    return { status: "unanswered", label: "Unanswered", detail: "Last prompt got no reply", eventId: last.id };
  }
  if (last.kind === "assistant_message") {
    return { status: "completed", label: "Completed", detail: "Agent replied last", eventId: last.id };
  }
  return { status: "unknown", label: "Unknown", eventId: last.id };
}

export function analyzeSession(events: SessionEvent[], opts: { live?: boolean } = {}): SessionInsights {
  const gaps = detectIdleGaps(events);
  return {
    loops: detectLoops(events),
    gaps,
    end: detectSessionEnd(events, opts.live),
    idleMs: gaps.filter((g) => g.kind !== "tool").reduce((a, g) => a + g.durationMs, 0),
    tests: detectTestRuns(events),
  };
}
