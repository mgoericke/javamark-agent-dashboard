/**
 * Parser for Claude Code transcripts (~/.claude/projects/<project>/<sessionId>.jsonl).
 *
 * Format notes (verified against real transcripts, Claude Code 2.x):
 * - One JSON object per line. Besides `user` / `assistant` / `system` there are many
 *   bookkeeping line types (`attachment`, `file-history-snapshot`, `ai-title`,
 *   `custom-title`, `cost-state`, `queue-operation`, `api-request*`, ...). Unknown
 *   types are ignored.
 * - Each `assistant` line carries exactly ONE content block. A single API message
 *   (`message.id`) is spread over several lines, and every one of them repeats the
 *   message's `usage`. Usage must therefore be de-duplicated per `message.id`.
 * - Tool results come back as `user` lines whose content holds `tool_result` blocks;
 *   the structured result (e.g. `structuredPatch` for edits) is in `toolUseResult`.
 * - Timestamps are not strictly monotonic in file order, so events are sorted.
 * - `isMeta` user lines are injected context, not something the user typed.
 */
import { detectIdleGaps, INTERRUPT_TEXT } from "../insights";
import { shortenedText } from "../limits";
import { promptText } from "../prompt-text";
import {
  addUsage,
  emptyUsage,
  type AgentSource,
  type FileChangeEvent,
  type FileOperation,
  type ParsedSession,
  type SessionEvent,
  type SessionSummary,
  type SubagentEvent,
  type TokenUsage,
  type TokenUsageEvent,
  type ToolCallEvent,
} from "../schema";

import { SHELL_TOOLS, shellFileChanges, type ShellFileChange } from "../shell-files";
import { ideFileChanges } from "./ide-tools";

const SOURCE = "claude-code" as const;

const FILE_TOOLS: Record<string, FileOperation> = {
  Write: "write",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
};
const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);
const KEPT_SYSTEM_SUBTYPES = new Set([
  "turn_duration",
  "compact_boundary",
  "informational",
  "local_command",
  "api_error",
]);

/* Loose shapes of the raw lines; everything is optional because the format drifts. */
interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens_details?: { thinking_tokens?: number } | null;
}
interface RawBlock {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}
interface RawLine {
  type?: string;
  subtype?: string;
  uuid?: string;
  sessionId?: string;
  timestamp?: string;
  cwd?: string;
  gitBranch?: string;
  version?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  agentId?: string;
  isApiErrorMessage?: boolean;
  content?: unknown;
  durationMs?: number;
  aiTitle?: string;
  customTitle?: string;
  totalCostUSD?: number;
  toolUseResult?: unknown;
  message?: {
    id?: string;
    role?: string;
    model?: string;
    content?: string | RawBlock[];
    usage?: RawUsage;
  };
}

export interface TranscriptMeta {
  startedAt?: string;
  sessionId?: string;
  aiTitle?: string;
  customTitle?: string;
  costUsd?: number;
  cwd?: string;
  gitBranch?: string;
  agentVersion?: string;
  /** Agent that wrote the session (default: Claude Code). */
  source?: AgentSource;
}

export interface ParsedTranscript {
  events: SessionEvent[];
  meta: TranscriptMeta;
  /** Lines that were not valid JSON. */
  invalidLines: number;
  /** Lines skipped because they exceeded the line size limit. */
  omittedLines?: number;
}

export interface ParseOptions {
  /** Fallback session id if the lines carry none (e.g. derived from the filename). */
  sessionId?: string;
  /** Marks every event as coming from this subagent. */
  agentId?: string;
  /** Parent subagent of a nested rollout. */
  parentAgentId?: string;
  /** Longest text kept per field (default 32 KB). */
  textLimit?: number;
  /** Skip detail-only analysis when building the sidebar index. */
  summaryOnly?: boolean;
  /** Line size limit used by the reader, only for messages. */
  maxLineBytes?: number;
}

function toUsage(u: RawUsage): TokenUsage {
  return {
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheCreation: u.cache_creation_input_tokens ?? 0,
    thinking: u.output_tokens_details?.thinking_tokens ?? 0,
  };
}

/** Flattens a tool_result `content` (string or block array) into text. */
export function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : JSON.stringify(content);
  return content
    .map((b: RawBlock) => {
      if (b?.type === "text") return b.text ?? "";
      if (b?.type === "image") return "[image]";
      return JSON.stringify(b);
    })
    .join("\n");
}

function countPatchLines(toolUseResult: unknown): { added: number; removed: number } | undefined {
  const patch = (toolUseResult as { structuredPatch?: { lines?: string[] }[] } | null)
    ?.structuredPatch;
  if (!Array.isArray(patch)) return undefined;
  let added = 0;
  let removed = 0;
  for (const hunk of patch) {
    for (const line of hunk.lines ?? []) {
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
    }
  }
  return { added, removed };
}

const MAX_DIFF_LINES = 400;

/** Builds a unified diff from `structuredPatch`, or an all-added diff for created files. */
export function buildDiff(toolUseResult: unknown, input: unknown): string | undefined {
  const r = toolUseResult as {
    type?: string;
    content?: unknown;
    structuredPatch?: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines?: string[] }[];
  } | null;
  const out: string[] = [];
  if (Array.isArray(r?.structuredPatch) && r.structuredPatch.length) {
    for (const h of r.structuredPatch) {
      out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...(h.lines ?? []));
    }
  } else {
    const content = r?.type === "create" ? r.content : (input as { content?: unknown } | null)?.content;
    if (typeof content !== "string") return undefined;
    const lines = content.split("\n");
    out.push(`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`));
  }
  if (out.length > MAX_DIFF_LINES) {
    return [...out.slice(0, MAX_DIFF_LINES), `… ${out.length - MAX_DIFF_LINES} weitere Zeilen`].join("\n");
  }
  return out.join("\n");
}

function filePathOf(input: unknown): string | undefined {
  const i = input as { file_path?: unknown; notebook_path?: unknown } | null;
  const p = i?.file_path ?? i?.notebook_path;
  return typeof p === "string" ? p : undefined;
}

/** Lines that never carry anything we show; skipped before JSON parsing. */
const SKIPPED_LINE = /^\{"type":"(api-request-blob|api-request|file-history-snapshot|queue-operation)"/;

const DEFAULT_TEXT_LIMIT = 32 * 1024;

/** Caps every string inside a tool input (e.g. the content of a Write). */
export function capValue(v: unknown, max: number, hit: { cut: boolean }, depth = 0): unknown {
  if (max === Infinity) return v;
  if (typeof v === "string") {
    if (v.length <= max) return v;
    hit.cut = true;
    return shortenedText(v, max);
  }
  if (depth > 6 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) {
    const preview = v.slice(0, 500).map((x) => capValue(x, max, hit, depth + 1));
    if (v.length > preview.length) {
      hit.cut = true;
      preview.push(`… (${v.length - preview.length} more items not loaded)`);
    }
    return preview;
  }
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = capValue(x, max, hit, depth + 1);
  return out;
}

/**
 * Incremental transcript parser: feed it one line at a time (see readLines), so
 * no transcript is ever held in memory as a whole. Texts are capped at
 * `textLimit` characters; events that lost text are flagged `truncated`.
 */
export class TranscriptParser {
  readonly events: SessionEvent[] = [];
  readonly meta: TranscriptMeta = {};
  invalidLines = 0;
  /** Lines that were too large to parse. */
  omittedLines = 0;
  /** Rough size of the kept data in bytes, for the cache budget. */
  approxBytes = 0;
  private pendingTools = new Map<string, ToolCallEvent>();
  /** Files a pending shell call changes; read from the uncut command when it starts. */
  private shellChanges = new Map<string, ShellFileChange[]>();
  private usageByMessage = new Map<string, TokenUsageEvent>();
  private readonly textLimit: number;

  constructor(private readonly opts: ParseOptions = {}) {
    this.textLimit = opts.textLimit ?? DEFAULT_TEXT_LIMIT;
  }

  private cap<E extends SessionEvent>(e: E, s: string): string {
    this.approxBytes += Math.min(s.length, this.textLimit) * 2;
    if (s.length <= this.textLimit) return s;
    e.truncated = true;
    return shortenedText(s, this.textLimit);
  }

  private push(e: SessionEvent) {
    this.approxBytes += 300;
    this.events.push(e);
  }

  /** A line above the size limit: only its head and tail are known. */
  addOversized(head: string, tail: string, bytes: number) {
    this.omittedLines++;
    const type = /"type":"([^"]+)"/.exec(head.slice(0, 2000))?.[1];
    if (type !== "user" && type !== "assistant") return;
    const timestamp = [...tail.matchAll(/"timestamp":"([^"]+)"/g)].pop()?.[1] ??
      /"timestamp":"([^"]+)"/.exec(head)?.[1];
    const note = `(not loaded: this transcript line is ${(bytes / 1024 / 1024).toFixed(1)} MB, above the ${((this.opts.maxLineBytes ?? 0) / 1024 / 1024 || 8).toFixed(0)} MB line limit)`;
    if (type === "user") {
      for (const m of head.matchAll(/"tool_use_id":"([^"]+)"/g)) {
        const call = this.pendingTools.get(m[1]);
        if (!call) continue;
        this.pendingTools.delete(m[1]);
        call.output = note;
        call.omittedBytes = bytes;
        call.omittedField = "output";
        call.truncated = true;
        call.isError = /"is_error":true/.test(head);
        if (timestamp) {
          call.completedAt = timestamp;
          const d = Date.parse(timestamp) - Date.parse(call.timestamp);
          if (Number.isFinite(d) && d >= 0) call.durationMs = d;
        }
      }
      return;
    }
    // assistant: a tool call with a gigantic input (e.g. a Write of a huge file)
    const tool = /"type":"tool_use","id":"([^"]+)","name":"([^"]+)"/.exec(head);
    const sessionId = /"sessionId":"([^"]+)"/.exec(head)?.[1] ?? this.opts.sessionId ?? "unknown";
    if (!tool || !timestamp) return;
    const call: ToolCallEvent = {
      id: tool[1], sessionId, timestamp, source: SOURCE, agentId: this.opts.agentId,
      kind: "tool_call", toolUseId: tool[1], name: tool[2], input: { note }, truncated: true, omittedBytes: bytes, omittedField: "input",
    };
    this.pendingTools.set(tool[1], call);
    this.push(call);
  }

  addLine(rawLine: string) {
    if (!rawLine.trim() || SKIPPED_LINE.test(rawLine)) return;
    let line: RawLine;
    try {
      line = JSON.parse(rawLine);
    } catch {
      this.invalidLines++;
      return;
    }
    const { meta, opts, pendingTools, usageByMessage } = this;
    const events = this.events;

    if (line.sessionId && !meta.sessionId) meta.sessionId = line.sessionId;
    if (line.type === "ai-title" && line.aiTitle) meta.aiTitle = line.aiTitle;
    if (line.type === "custom-title" && line.customTitle) meta.customTitle = line.customTitle;
    if (line.type === "cost-state" && typeof line.totalCostUSD === "number") {
      meta.costUsd = line.totalCostUSD;
    }
    if (line.type !== "user" && line.type !== "assistant" && line.type !== "system") return;
    if (!line.timestamp) return;

    if (!meta.cwd && line.cwd) meta.cwd = line.cwd;
    if (!meta.gitBranch && line.gitBranch) meta.gitBranch = line.gitBranch;
    if (!meta.agentVersion && line.version) meta.agentVersion = line.version;

    const sessionId = line.sessionId ?? opts.sessionId ?? "unknown";
    const agentId = opts.agentId ?? (line.isSidechain ? line.agentId ?? "sidechain" : undefined);
    const base = { sessionId, timestamp: line.timestamp, source: SOURCE, agentId };
    const lineId = line.uuid ?? `${line.timestamp}-${events.length}`;

    if (line.type === "system") {
      if (line.subtype && KEPT_SYSTEM_SUBTYPES.has(line.subtype)) {
        const ev: SessionEvent = {
          ...base,
          id: lineId,
          kind: "system",
          subtype: line.subtype,
          durationMs: line.durationMs,
        };
        if (typeof line.content === "string") ev.text = this.cap(ev, line.content);
        this.push(ev);
      }
      return;
    }

    const content = line.message?.content;

    if (line.type === "user") {
      if (line.isMeta) return;
      if (typeof content === "string") {
        const ev = userTextEvent(base, lineId, content);
        if (ev) this.pushText(ev);
        return;
      }
      const texts: string[] = [];
      for (const block of content ?? []) {
        if (block.type === "text" && block.text) texts.push(block.text);
        if (block.type !== "tool_result" || !block.tool_use_id) continue;
        const call = pendingTools.get(block.tool_use_id);
        if (!call) continue; // result without a known request (e.g. after compaction)
        pendingTools.delete(block.tool_use_id);
        const shellChanges = this.shellChanges.get(block.tool_use_id) ?? [];
        this.shellChanges.delete(block.tool_use_id);
        call.output = this.cap(call, toolResultText(block.content));
        call.isError = block.is_error === true;
        call.completedAt = line.timestamp;
        const d = Date.parse(line.timestamp) - Date.parse(call.timestamp);
        if (Number.isFinite(d) && d >= 0) call.durationMs = d;

        const op = FILE_TOOLS[call.name];
        const path = filePathOf(call.input);
        if (op && path && !call.isError) {
          const r = line.toolUseResult as { type?: string } | undefined;
          const lines = countPatchLines(line.toolUseResult);
          const change: FileChangeEvent = {
            ...base,
            agentId: call.agentId,
            id: `${call.toolUseId}:file`,
            kind: "file_change",
            toolUseId: call.toolUseId,
            path,
            operation: r?.type === "create" ? "create" : op,
            linesAdded: lines?.added,
            linesRemoved: lines?.removed,
          };
          const diff = buildDiff(line.toolUseResult, call.input);
          if (diff !== undefined) change.diff = this.cap(change, diff);
          if (change.operation === "create") {
            const content = (r as { content?: unknown } | undefined)?.content ??
              (call.input as { content?: unknown } | null)?.content;
            if (typeof content === "string") {
              change.linesAdded = content.split("\n").length;
              change.linesRemoved = 0;
            }
          }
          this.push(change);
        } else if (!call.isError) {
          // Edits made through an IDE's MCP server (e.g. IntelliJ).
          ideFileChanges(call.name, call.input, line.cwd).forEach((c, i) => {
            const change: FileChangeEvent = {
              ...base,
              agentId: call.agentId,
              id: `${call.toolUseId}:file${i ? `:${i}` : ""}`,
              kind: "file_change",
              toolUseId: call.toolUseId,
              path: c.path,
              operation: c.operation,
              linesAdded: c.linesAdded,
              linesRemoved: c.linesRemoved,
            };
            if (c.diff !== undefined) change.diff = this.cap(change, c.diff);
            this.push(change);
          });
          shellChanges.forEach((c, i) => {
            this.push({
              ...base,
              agentId: call.agentId,
              id: `${call.toolUseId}:file${i ? `:${i}` : ""}`,
              kind: "file_change",
              toolUseId: call.toolUseId,
              path: c.path,
              operation: c.operation,
              via: "shell",
            });
          });
        }
      }
      const ev = texts.length ? userTextEvent(base, lineId, texts.join("\n")) : undefined;
      if (ev) this.pushText(ev);
      return;
    }

    // assistant
    const msg = line.message;
    if (line.isApiErrorMessage) {
      const errText = Array.isArray(content)
        ? content.map((b) => b.text ?? "").join("\n")
        : String(content ?? "");
      const ev: SessionEvent = { ...base, id: lineId, kind: "system", subtype: "api_error" };
      ev.text = this.cap(ev, errText);
      this.push(ev);
      return;
    }
    if (msg?.usage && msg.id && msg.model !== "<synthetic>") {
      const existing = usageByMessage.get(msg.id);
      if (existing) {
        existing.usage = toUsage(msg.usage); // later lines carry the final numbers
      } else {
        const ev: TokenUsageEvent = {
          ...base,
          id: `${msg.id}:usage`,
          kind: "token_usage",
          messageId: msg.id,
          model: msg.model,
          usage: toUsage(msg.usage),
        };
        usageByMessage.set(msg.id, ev);
        this.push(ev);
      }
    }
    if (!Array.isArray(content)) return;
    content.forEach((block, i) => {
      const id = `${lineId}:${i}`;
      if (block.type === "text" && block.text) {
        const ev: SessionEvent = { ...base, id, kind: "assistant_message", text: "", model: msg?.model };
        ev.text = this.cap(ev, block.text);
        this.push(ev);
      } else if (block.type === "thinking" && block.thinking) {
        const ev: SessionEvent = { ...base, id, kind: "thinking", text: "" };
        ev.text = this.cap(ev, block.thinking);
        this.push(ev);
      } else if (block.type === "tool_use" && block.id && block.name) {
        const hit = { cut: false };
        const call: ToolCallEvent = {
          ...base,
          id: block.id,
          kind: "tool_call",
          toolUseId: block.id,
          name: block.name,
          input: capValue(block.input, this.textLimit, hit),
        };
        if (hit.cut) call.truncated = true;
        pendingTools.set(block.id, call);
        this.push(call);
        const command = (block.input as { command?: unknown } | undefined)?.command;
        if (SHELL_TOOLS.has(block.name) && typeof command === "string") {
          const changes = shellFileChanges(command, line.cwd ?? meta.cwd, meta.cwd);
          if (changes.length) this.shellChanges.set(block.id, changes);
        }
        if (SUBAGENT_TOOLS.has(block.name)) {
          const input = (block.input ?? {}) as Record<string, unknown>;
          const sub: SubagentEvent = {
            ...base,
            id: `${block.id}:subagent`,
            kind: "subagent",
            toolUseId: block.id,
            subagentType: typeof input.subagent_type === "string" ? input.subagent_type : undefined,
            description: typeof input.description === "string" ? input.description : undefined,
          };
          if (typeof input.prompt === "string") sub.prompt = this.cap(sub, input.prompt);
          this.push(sub);
        }
      }
    });
  }

  private pushText(ev: SessionEvent) {
    if ("text" in ev && typeof ev.text === "string") ev.text = this.cap(ev, ev.text);
    this.push(ev);
  }

  result(): ParsedTranscript {
    return { events: this.events, meta: this.meta, invalidLines: this.invalidLines, omittedLines: this.omittedLines };
  }
}

/** Parses one transcript file (main session or a single subagent) from a string. */
export function parseTranscript(text: string, opts: ParseOptions = {}): ParsedTranscript {
  const p = new TranscriptParser(opts);
  for (const line of text.split("\n")) p.addLine(line);
  return p.result();
}

/** Stable chronological sort (file order breaks ties). */
export function sortEvents<T extends { timestamp: string }>(events: T[]): T[] {
  return events
    .map((e, i) => ({ e, i, t: Date.parse(e.timestamp) }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.e);
}

/** Envelopes that Claude Code injects as user lines but that nobody typed. */
const MACHINE_ENVELOPES = /^<(task-notification|local-command-stdout|local-command-stderr|bash-stdout|bash-stderr)\b/;

export const stripSystemReminders = (text: string) =>
  text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();

/**
 * User-line text becomes a prompt only if a person wrote it: injected
 * system reminders are dropped, machine notifications become system events.
 */
function userTextEvent(
  base: { sessionId: string; timestamp: string; source: SessionEvent["source"]; agentId?: string },
  id: string,
  raw: string,
): SessionEvent | undefined {
  const text = stripSystemReminders(raw);
  if (!text) return undefined;
  const m = MACHINE_ENVELOPES.exec(text);
  if (m) return { ...base, id, kind: "system", subtype: m[1], text: promptTitle(text, 200) };
  // Esc in Claude Code: "[Request interrupted by user]" (… "for tool use"). Not a prompt.
  if (INTERRUPT_TEXT.test(text)) return { ...base, id, kind: "system", subtype: "interrupted", text };
  return { ...base, id, kind: "user_prompt", text };
}

/**
 * Turns a raw prompt into a readable one-line title: drops injected
 * <system-reminder> blocks and strips XML-ish wrappers (e.g. remote-session envelopes).
 */
export function promptTitle(text: string, max = 80): string | undefined {
  const cleaned = promptText(stripSystemReminders(text))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, max) : undefined;
}

export function summarize(id: string, events: SessionEvent[], meta: TranscriptMeta): SessionSummary {
  // Parse inherited history for replay and cumulative token baselines. Only
  // events from the rollout's own start belong in this session's summary.
  const codexStart = meta.source === "codex" && meta.startedAt ? Date.parse(meta.startedAt) : NaN;
  const hasCodexStart = Number.isFinite(codexStart);
  const ownEvents = hasCodexStart ? events.filter((e) => Date.parse(e.timestamp) >= codexStart) : events;
  let tokens = emptyUsage();
  const tokensByModel: Record<string, TokenUsage> = {};
  const toolUsage: SessionSummary["toolUsage"] = {};
  const files = new Set<string>();
  let toolCallCount = 0;
  let userPromptCount = 0;
  let assistantMessageCount = 0;
  let subagentCount = 0;
  let activeDurationMs: number | undefined;
  let firstPrompt: string | undefined;

  let truncatedEvents = 0;
  for (const e of ownEvents) {
    if (e.truncated) truncatedEvents++;
    switch (e.kind) {
      case "token_usage": {
        tokens = addUsage(tokens, e.usage);
        const m = e.model ?? "unknown";
        tokensByModel[m] = addUsage(tokensByModel[m] ?? emptyUsage(), e.usage);
        break;
      }
      case "tool_call": {
        toolCallCount++;
        const s = (toolUsage[e.name] ??= { count: 0, errors: 0, totalDurationMs: 0 });
        s.count++;
        if (e.isError) s.errors++;
        if (e.durationMs !== undefined) s.totalDurationMs += e.durationMs;
        break;
      }
      case "file_change":
        files.add(e.path);
        break;
      case "user_prompt":
        if (!e.agentId) {
          userPromptCount++;
          firstPrompt ??= e.text;
        }
        break;
      case "assistant_message":
        assistantMessageCount++;
        break;
      case "subagent":
        subagentCount++;
        break;
      case "system":
        if (e.subtype === "turn_duration" && e.durationMs !== undefined) {
          activeDurationMs = (activeDurationMs ?? 0) + e.durationMs;
        }
        break;
    }
  }

  const times = ownEvents.map((e) => Date.parse(e.timestamp)).filter(Number.isFinite);
  if (hasCodexStart) {
    times.push(codexStart);
    // Results update the original call and may be the last record in the log.
    for (const e of ownEvents) {
      if (e.kind === "tool_call" && e.completedAt) times.push(Date.parse(e.completedAt));
    }
  }
  const start = times.length ? times.reduce((a, b) => (b < a ? b : a)) : undefined;
  const end = times.length ? times.reduce((a, b) => (b > a ? b : a)) : undefined;
  const durationMs = start !== undefined && end !== undefined ? end - start : undefined;
  // Everything but the pauses in which nothing happened. Turn times reported by the agent
  // count if they are higher: they include silent thinking, but miss interrupted turns.
  if (durationMs !== undefined) {
    const idle = detectIdleGaps(ownEvents).reduce((a, g) => (g.kind === "tool" ? a : a + g.durationMs), 0);
    activeDurationMs = Math.min(durationMs, Math.max(durationMs - idle, activeDurationMs ?? 0));
  }
  const title =
    meta.customTitle ??
    meta.aiTitle ??
    (firstPrompt ? promptTitle(firstPrompt) : undefined) ??
    id;

  return {
    id,
    source: meta.source ?? SOURCE,
    title,
    cwd: meta.cwd,
    gitBranch: meta.gitBranch,
    agentVersion: meta.agentVersion,
    startedAt: start !== undefined ? new Date(start).toISOString() : undefined,
    endedAt: end !== undefined ? new Date(end).toISOString() : undefined,
    durationMs,
    activeDurationMs,
    models: Object.keys(tokensByModel).sort(),
    tokens,
    tokensByModel,
    costUsd: meta.costUsd,
    toolUsage,
    toolCallCount,
    userPromptCount,
    assistantMessageCount,
    subagentCount,
    filesChanged: [...files].sort(),
    ...(truncatedEvents ? { truncatedEvents } : {}),
  };
}

/**
 * Builds a full session from the main transcript plus any subagent transcripts
 * (`<sessionId>/subagents/agent-<id>.jsonl`).
 */
export function buildSession(
  id: string,
  mainText: string,
  subagents: { agentId: string; text: string }[] = [],
): ParsedSession {
  return assembleSession(
    id,
    parseTranscript(mainText, { sessionId: id }),
    subagents.map((sub) => parseTranscript(sub.text, { sessionId: id, agentId: sub.agentId })),
  );
}

/** Combines a parsed main transcript and its subagent transcripts into one session. */
export function assembleSession(id: string, main: ParsedTranscript, subs: ParsedTranscript[] = []): ParsedSession {
  const all = [...main.events];
  let omittedLines = main.omittedLines ?? 0;
  for (const sub of subs) {
    // A child can copy its parent's history. Parse it for cumulative usage
    // baselines, then merge only the child's own work into the parent.
    const childStart = sub.meta.source === "codex" && sub.meta.startedAt ? Date.parse(sub.meta.startedAt) : undefined;
    for (const e of sub.events) {
      if (childStart === undefined || Date.parse(e.timestamp) >= childStart) all.push(e);
    }
    omittedLines += sub.omittedLines ?? 0;
  }
  const events = sortEvents(all);
  const start = main.meta.startedAt;
  const first = events[0]?.timestamp;
  if (first || start) {
    const timestamp = start && (main.meta.source === "codex" || !first || Date.parse(start) < Date.parse(first)) ? start : first;
    // Keep parent history in chronological replay order, with the fork's
    // session_start marker at its actual start rather than the parent's.
    const index = main.meta.source === "codex"
      ? events.findIndex((e) => Date.parse(e.timestamp) >= Date.parse(timestamp))
      : 0;
    events.splice(index < 0 ? events.length : index, 0, {
      id: `${id}:start`,
      kind: "session_start",
      sessionId: id,
      timestamp,
      source: main.meta.source ?? SOURCE,
      cwd: main.meta.cwd,
      gitBranch: main.meta.gitBranch,
      agentVersion: main.meta.agentVersion,
    });
  }
  const summary = summarize(id, events, main.meta);
  if (omittedLines) summary.omittedLines = omittedLines;
  return { summary, events };
}

/**
 * File changes for tool calls that are only known from live hooks (the transcript
 * was not found or lags behind). The hook's tool_response is the same object the
 * transcript stores as toolUseResult; when it was cut, the diff falls back to the
 * tool input. Calls that already have a file change are skipped.
 */
export function fileChangesFromHooks(events: SessionEvent[], cwd?: string): FileChangeEvent[] {
  // Changes the hook captured with git don't count: the guesses are merged with them later.
  const have = new Set(events.flatMap((e) => (e.kind === "file_change" && e.diffFrom !== "git" ? [e.toolUseId] : [])));
  const out: FileChangeEvent[] = [];
  for (const e of events) {
    if (e.kind !== "tool_call" || e.origin !== "hook" || e.output === undefined || e.isError || have.has(e.toolUseId)) continue;
    const base = {
      sessionId: e.sessionId,
      timestamp: e.completedAt ?? e.timestamp,
      source: e.source,
      agentId: e.agentId,
      origin: "hook" as const,
      kind: "file_change" as const,
      toolUseId: e.toolUseId,
    };
    const op = FILE_TOOLS[e.name];
    const path = filePathOf(e.input);
    if (op && path) {
      let result: unknown;
      try {
        result = JSON.parse(e.output);
      } catch {
        result = undefined;
      }
      const r = result as { type?: string } | undefined;
      const lines = countPatchLines(result);
      const change: FileChangeEvent = {
        ...base,
        id: `${e.toolUseId}:file`,
        path,
        operation: r?.type === "create" ? "create" : op,
        linesAdded: lines?.added,
        linesRemoved: lines?.removed,
      };
      const i = e.input as { old_string?: unknown; new_string?: unknown } | null;
      const diff =
        buildDiff(result, e.input) ??
        (typeof i?.old_string === "string" && typeof i?.new_string === "string"
          ? [...i.old_string.split("\n").map((l) => `-${l}`), ...i.new_string.split("\n").map((l) => `+${l}`)].join("\n")
          : undefined);
      if (diff !== undefined) change.diff = diff;
      if (change.operation === "create") {
        const content = (r as { content?: unknown } | undefined)?.content ?? (e.input as { content?: unknown } | null)?.content;
        if (typeof content === "string") {
          change.linesAdded = content.split("\n").length;
          change.linesRemoved = 0;
        }
      }
      out.push(change);
      continue;
    }
    ideFileChanges(e.name, e.input, cwd).forEach((c, n) => {
      const change: FileChangeEvent = {
        ...base,
        id: `${e.toolUseId}:file${n ? `:${n}` : ""}`,
        path: c.path,
        operation: c.operation,
        linesAdded: c.linesAdded,
        linesRemoved: c.linesRemoved,
      };
      if (c.diff !== undefined) change.diff = c.diff;
      out.push(change);
    });
    const command = (e.input as { command?: unknown } | null)?.command;
    if (SHELL_TOOLS.has(e.name) && typeof command === "string") {
      shellFileChanges(command, cwd).forEach((c, n) => {
        out.push({ ...base, id: `${e.toolUseId}:file${n ? `:${n}` : ""}`, path: c.path, operation: c.operation, via: "shell" });
      });
    }
  }
  return out;
}
