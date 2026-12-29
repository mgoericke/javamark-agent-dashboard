/**
 * Agent Pulse: a compact, glanceable snapshot of a session for the second-screen view.
 *
 * The full session (hundreds or thousands of events) stays on the server; the Pulse
 * view only gets the last few beats, the files the agent is busy with, rates and the
 * Agent Health verdicts. That keeps the payload small however long the session runs.
 */
import { analyzeSession, INTERRUPT_TEXT, isBlocking } from "./insights";
import { readPath } from "./graph";
import { subagentCalls } from "./subagent-names";
import { projectName, shortPath, toolInputSummary, totalTokens } from "./format";
import type { AgentSource, ParsedSession, SessionActivity, SessionEvent } from "./schema";
import type { SessionEndStatus } from "./insights";
import type { TestStatus } from "./test-runs";

/** How many beats (recent events) a pulse snapshot carries. */
export const PULSE_BEATS = 40;
/** How many recently touched files are shown around a session. */
export const PULSE_FILES = 10;
/** Rates are measured over this window. */
export const PULSE_RATE_WINDOW_MS = 5 * 60_000;

export type BeatKind = "prompt" | "reply" | "think" | "tool" | "read" | "file" | "test" | "subagent";

export interface PulseBeat {
  id: string;
  kind: BeatKind;
  /** Epoch ms. */
  at: number;
  /** Short label: tool name, file name, "Prompt" … */
  label: string;
  /** One line of detail: command, path, the start of a prompt … */
  detail?: string;
  /** Tool calls: failed / still running. Tests: red/green. */
  status?: "ok" | "error" | "running" | TestStatus;
  /** Files: the file the beat touches (key into `files`). */
  file?: string;
  /** Files: lines added / removed. */
  added?: number;
  removed?: number;
  subagent?: boolean;
}

export interface PulseFile {
  path: string;
  /** Short, readable name. */
  name: string;
  changes: number;
  reads: number;
  added: number;
  removed: number;
  lastAt: number;
  /** Changed by a shell command (no diff). */
  viaShell?: boolean;
  test?: boolean;
}

export interface PulseSession {
  id: string;
  source: AgentSource;
  title: string;
  project: string;
  branch?: string;
  live: boolean;
  startedAt?: number;
  lastEventAt?: number;
  /** What the agent is doing right now, if a call is still running. */
  now?: string;
  tokens: number;
  /** Tokens (fresh + cache) per minute over the rate window. */
  tokensPerMin: number;
  toolCalls: number;
  /** Tool calls per minute over the rate window. */
  callsPerMin: number;
  errors: number;
  filesChanged: number;
  subagents: number;
  health: {
    end: SessionEndStatus;
    endLabel: string;
    loops: number;
    loopLabel?: string;
    testWarnings: number;
    testWarningLabel?: string;
    lastTest?: { status: TestStatus; passed?: number; failed?: number; runner: string };
    testRuns: { status: TestStatus; at: number }[];
  };
  files: PulseFile[];
  beats: PulseBeat[];
}

const firstLine = (s: string, max = 90) => {
  const line = s.trim().split("\n")[0] ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

const TEST_FILE = /(^|[\\/])(tests?|__tests__|spec)[\\/]|\.(test|spec)\.[\w]+$|_test\.\w+$|Test\.(java|kt)$/;

/** Turns a parsed session into a Pulse snapshot. `now` only matters for the rates. */
export function pulseOf(session: ParsedSession & SessionActivity, now = Date.now()): PulseSession {
  const { summary: s } = session;
  // A fork's replay can begin before its own session_start marker.
  const start = s.source === "codex" ? session.events.findIndex((e) => e.kind === "session_start") : 0;
  const events = start > 0 ? session.events.slice(start) : session.events;
  const insights = analyzeSession(events, { live: session.live });
  const testByEvent = new Map(insights.tests.runs.map((r) => [r.eventId, r]));
  const spawns = subagentCalls(events);
  const changedByTool = new Set(events.filter((e) => e.kind === "file_change").map((e) => e.toolUseId));

  const beatOf = (e: SessionEvent): PulseBeat | undefined => {
    const at = Date.parse(e.timestamp);
    const base = { id: e.id, at, subagent: Boolean(e.agentId) || undefined };
    switch (e.kind) {
      case "user_prompt":
        if (e.agentId) return undefined;
        if (INTERRUPT_TEXT.test(e.text)) return { ...base, kind: "prompt", label: "Interrupted", status: "error" };
        return { ...base, kind: "prompt", label: "Prompt", detail: firstLine(e.text) };
      case "assistant_message":
        return e.text.trim() ? { ...base, kind: "reply", label: "Reply", detail: firstLine(e.text) } : undefined;
      case "thinking":
        return { ...base, kind: "think", label: "Thinking" };
      case "subagent":
        return { ...base, kind: "subagent", label: e.subagentType ?? "Subagent", detail: e.description };
      case "file_change":
        return {
          ...base,
          kind: "file",
          label: baseName(e.path),
          detail: `${e.operation}${e.via === "shell" ? " via shell" : ""}`,
          file: e.path,
          added: e.linesAdded,
          removed: e.linesRemoved,
        };
      case "tool_call": {
        const test = testByEvent.get(e.id);
        if (test) {
          const counts = test.failed ? `${test.failed} failed` : test.passed !== undefined ? `${test.passed} passed` : undefined;
          return { ...base, kind: "test", label: test.runner, detail: counts ?? firstLine(test.command, 60), status: test.status };
        }
        // Edits are shown as file beats (the file_change event of the same call).
        if (changedByTool.has(e.toolUseId)) return undefined;
        // Subagent calls are shown by their subagent event.
        if (spawns.has(e.toolUseId)) return undefined;
        const status = e.output === undefined ? "running" : e.isError ? "error" : "ok";
        const read = readPath(e, s.cwd);
        if (read) return { ...base, kind: "read", label: baseName(read), detail: e.name, file: read, status };
        return { ...base, kind: "tool", label: e.name, detail: firstLine(shortPath(toolInputSummary(e.input), s.cwd), 70), status };
      }
      default:
        return undefined;
    }
  };

  // Files, newest activity first.
  const files = new Map<string, PulseFile>();
  const touch = (path: string, at: number) => {
    let f = files.get(path);
    if (!f) {
      f = { path, name: shortPath(path, s.cwd), changes: 0, reads: 0, added: 0, removed: 0, lastAt: at, test: TEST_FILE.test(path) || undefined };
      files.set(path, f);
    }
    f.lastAt = Math.max(f.lastAt, at);
    return f;
  };

  let tokensInWindow = 0;
  let callsInWindow = 0;
  let errors = 0;
  let running: string | undefined;
  const lastEventAt = events.length ? Date.parse(events.at(-1)!.timestamp) : undefined;
  // Rates are measured against the session's own clock when it is not live (replays, screenshots).
  const ref = session.live ? now : (lastEventAt ?? now);
  for (const e of events) {
    const at = Date.parse(e.timestamp);
    const recent = ref - at <= PULSE_RATE_WINDOW_MS;
    if (e.kind === "token_usage" && recent) tokensInWindow += totalTokens(e.usage);
    if (e.kind === "tool_call") {
      if (recent) callsInWindow++;
      if (e.isError) errors++;
      if (isBlocking(e)) running = `${e.name} ${firstLine(shortPath(toolInputSummary(e.input), s.cwd), 50)}`.trim();
      const read = readPath(e, s.cwd);
      if (read && !changedByTool.has(e.toolUseId)) touch(read, at).reads++;
    }
    if (e.kind === "file_change") {
      const f = touch(e.path, at);
      f.changes++;
      f.added += e.linesAdded ?? 0;
      f.removed += e.linesRemoved ?? 0;
      if (e.via === "shell") f.viaShell = true;
    }
  }
  if (!session.live) running = undefined;

  const beats: PulseBeat[] = [];
  for (let i = events.length - 1; i >= 0 && beats.length < PULSE_BEATS; i--) {
    const b = beatOf(events[i]);
    if (b) beats.push(b);
  }
  beats.reverse();

  const minutes = PULSE_RATE_WINDOW_MS / 60_000;
  const firstAt = events.length ? Date.parse(events[0].timestamp) : 0;
  const last = insights.tests.last;
  const lastLoop = insights.loops.at(-1);
  const lastWarning = insights.tests.warnings.at(-1);
  return {
    id: s.id,
    source: s.source,
    title: s.title,
    project: projectName(s.cwd),
    branch: s.gitBranch,
    live: session.live,
    startedAt: s.startedAt ? Date.parse(s.startedAt) : undefined,
    lastEventAt,
    now: running,
    tokens: totalTokens(s.tokens),
    tokensPerMin: Math.round(tokensInWindow / minutes),
    toolCalls: s.toolCallCount,
    callsPerMin: Math.round((callsInWindow / minutes) * 10) / 10,
    errors,
    filesChanged: s.filesChanged.length,
    subagents: s.subagentCount,
    health: {
      end: insights.end.status,
      endLabel: insights.end.label,
      loops: insights.loops.length,
      loopLabel: lastLoop ? `${lastLoop.tool} ${lastLoop.count}× same input` : undefined,
      testWarnings: insights.tests.warnings.length,
      testWarningLabel: lastWarning?.label,
      lastTest: last ? { status: last.status, passed: last.passed, failed: last.failed, runner: last.runner } : undefined,
      testRuns: insights.tests.runs.slice(-12).map((r) => ({ status: r.status, at: firstAt + r.at })),
    },
    files: [...files.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, PULSE_FILES),
    beats,
  };
}
