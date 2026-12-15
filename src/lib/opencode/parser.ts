/**
 * Converts OpenCode sessions (rows of its SQLite database) into the shared event schema.
 *
 * OpenCode keeps everything in `~/.local/share/opencode/opencode.db`. Two layouts exist:
 *
 * - **1.x** (`session`, `message`, `part`): a message row holds `{ role, time, modelID,
 *   tokens, cost, ... }`, its parts are separate rows (`text`, `reasoning`, `tool`,
 *   `step-start`, `step-finish`, `patch`, `subtask`, `compaction`, ...). Tool parts carry
 *   `{ callID, tool, state: { status, input, output, error, metadata, time } }`.
 * - **2.x** (`session_v2`, `session_message`, `session_part`): a message row has a `type`
 *   (`user`, `assistant`, `shell`, `compaction`, `idle`, ...); an assistant row's
 *   `data.content` holds `text` / `reasoning` / `tool` items, which newer builds move
 *   into `session_part` rows (ordered by `ordinal`).
 *
 * Subagents run in child sessions (`parent_id`); their events get the child session id
 * as `agentId`, like Claude Code's subagent transcripts.
 *
 * Token counts: OpenCode reports `input` without cache and `output` without reasoning,
 * so reasoning is added to `output` here (the schema counts thinking as part of output).
 */
import path from "node:path";
import {
  type FileChangeEvent,
  type FileOperation,
  type ParsedSession,
  type SessionEvent,
  type SubagentEvent,
  type TokenUsage,
  type TokenUsageEvent,
  type ToolCallEvent,
} from "../schema";
import { sortEvents, summarize } from "../claude/parser";
import { SHELL_TOOLS, shellFileChanges } from "../shell-files";

const SOURCE = "opencode" as const;

/** Tools that start a subagent (1.x: task, 2.x: subagent). */
export const OPENCODE_SUBAGENT_TOOLS = new Set(["task", "subagent"]);

export interface OcSessionRow {
  id: string;
  parent_id?: string | null;
  title?: string | null;
  directory?: string | null;
  version?: string | null;
  time_created?: number | null;
  time_updated?: number | null;
}

/** 1.x message row (`message` table). */
export interface OcV1MessageRow {
  id: string;
  session_id: string;
  time_created: number;
  data: string | Record<string, unknown>;
}

/** 1.x part row (`part` table). */
export interface OcV1PartRow {
  id: string;
  message_id: string;
  session_id: string;
  time_created: number;
  data: string | Record<string, unknown>;
}

/** 2.x message row (`session_message` table). */
export interface OcV2MessageRow {
  id: string;
  session_id: string;
  type: string;
  seq: number;
  time_created: number;
  data: string | Record<string, unknown>;
}

/** 2.x part row (`session_part` table). */
export interface OcV2PartRow {
  message_id: string;
  ordinal: number;
  type: string;
  time_created: number;
  data: string | Record<string, unknown>;
}

export type OcRows =
  | { layout: "v1"; sessions: OcSessionRow[]; messages: OcV1MessageRow[]; parts: OcV1PartRow[] }
  | { layout: "v2"; sessions: OcSessionRow[]; messages: OcV2MessageRow[]; parts: OcV2PartRow[] };

export interface OcParseOptions {
  /** Longest text kept per field (default 32 KB). */
  textLimit?: number;
}

/* Loose shapes: everything optional because the format keeps moving. */
type Obj = Record<string, unknown>;
interface RawTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const iso = (ms: number | undefined, fallback: number) => new Date(ms ?? fallback).toISOString();

function json(v: string | Obj): Obj {
  if (typeof v !== "string") return v;
  try {
    const parsed = JSON.parse(v);
    return isObj(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function toUsage(t: RawTokens | undefined): TokenUsage {
  const reasoning = t?.reasoning ?? 0;
  return {
    input: t?.input ?? 0,
    output: (t?.output ?? 0) + reasoning,
    cacheRead: t?.cache?.read ?? 0,
    cacheCreation: t?.cache?.write ?? 0,
    thinking: reasoning,
  };
}

const MAX_DIFF_LINES = 400;

/** Hunks of a unified diff: drops the `Index:` / `---` / `+++` header, caps the length. */
export function hunksOnly(patch: string): string | undefined {
  const lines = patch.replace(/\n$/, "").split("\n");
  const first = lines.findIndex((l) => l.startsWith("@@"));
  if (first < 0) return undefined;
  const out = lines.slice(first).filter((l) => !l.startsWith("\\ No newline"));
  if (out.length > MAX_DIFF_LINES) {
    return [...out.slice(0, MAX_DIFF_LINES), `… ${out.length - MAX_DIFF_LINES} more lines`].join("\n");
  }
  return out.join("\n");
}

function countDiff(diff: string | undefined) {
  let added = 0;
  let removed = 0;
  for (const l of diff?.split("\n") ?? []) {
    if (l.startsWith("+")) added++;
    else if (l.startsWith("-")) removed++;
  }
  return { added, removed };
}

const filePathOf = (input: unknown) => {
  const i = isObj(input) ? input : {};
  return str(i.filePath) ?? str(i.path) ?? str(i.file_path);
};

/** One parsed tool call, independent of the storage layout. */
interface ToolCall {
  id: string;
  callId: string;
  name: string;
  input: unknown;
  output?: string;
  isError: boolean;
  /** Still running (no result yet). */
  running: boolean;
  metadata: Obj;
  start: number;
  end?: number;
}

/** Collects events with capped texts; one instance per session tree. */
class Builder {
  readonly events: SessionEvent[] = [];
  approxBytes = 0;
  costUsd = 0;
  hasCost = false;
  private readonly limit: number;
  /** Working directory of each session, to make relative file paths absolute. */
  readonly dirs = new Map<string, string>();

  constructor(opts: OcParseOptions) {
    this.limit = opts.textLimit ?? 32 * 1024;
  }

  /** One file, one path: OpenCode reports some paths relative to the session's directory. */
  resolvePath(p: string, sessionId: string): string {
    const dir = this.dirs.get(sessionId);
    if (!dir || path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p)) return path.normalize(p);
    return path.join(dir, p);
  }

  cap(e: SessionEvent, s: string): string {
    this.approxBytes += Math.min(s.length, this.limit) * 2;
    if (s.length <= this.limit) return s;
    e.truncated = true;
    return `${s.slice(0, this.limit)}\n… (${(s.length - this.limit).toLocaleString("en-US")} more characters not loaded)`;
  }

  capValue(v: unknown, hit: { cut: boolean }, depth = 0): unknown {
    if (typeof v === "string") {
      if (v.length <= this.limit) return v;
      hit.cut = true;
      return `${v.slice(0, this.limit)}\n… (${(v.length - this.limit).toLocaleString("en-US")} more characters not loaded)`;
    }
    if (depth > 6 || v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.slice(0, 500).map((x) => this.capValue(x, hit, depth + 1));
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) out[k] = this.capValue(x, hit, depth + 1);
    return out;
  }

  push(e: SessionEvent) {
    this.approxBytes += 300;
    this.events.push(e);
  }

  text(base: Base, id: string, kind: "user_prompt" | "assistant_message" | "thinking", text: string, model?: string) {
    if (!text.trim()) return;
    const e = { ...base, id, kind, text: "" } as SessionEvent & { text: string };
    if (kind === "assistant_message" && model) (e as { model?: string }).model = model;
    e.text = this.cap(e, text);
    this.push(e);
  }

  usage(base: Base, messageId: string, model: string | undefined, tokens: RawTokens | undefined, cost: unknown) {
    const c = num(cost);
    if (c !== undefined) {
      this.costUsd += c;
      this.hasCost = true;
    }
    if (!tokens) return;
    const usage = toUsage(tokens);
    if (!usage.input && !usage.output && !usage.cacheRead && !usage.cacheCreation) return;
    const e: TokenUsageEvent = { ...base, id: `${messageId}:usage`, kind: "token_usage", messageId, model, usage };
    this.push(e);
  }

  system(base: Base, id: string, subtype: string, text?: string) {
    const e: SessionEvent = { ...base, id, kind: "system", subtype };
    if (text) e.text = this.cap(e, text);
    this.push(e);
  }

  tool(base: Base, t: ToolCall, ownSessionId = base.sessionId) {
    const hit = { cut: false };
    const call: ToolCallEvent = {
      ...base,
      timestamp: iso(t.start, Date.parse(base.timestamp)),
      id: t.id,
      kind: "tool_call",
      toolUseId: t.callId,
      name: t.name,
      input: this.capValue(t.input, hit),
    };
    if (hit.cut) call.truncated = true;
    if (!t.running) {
      call.output = this.cap(call, t.output ?? "");
      // OpenCode reports a failing shell command as "completed" with its exit code in the metadata.
      const exit = t.metadata.exit;
      call.isError = t.isError || (t.name === "bash" && typeof exit === "number" && exit !== 0);
      if (t.end !== undefined) {
        call.completedAt = iso(t.end, t.start);
        if (t.end >= t.start) call.durationMs = t.end - t.start;
      }
    }
    this.push(call);

    if (OPENCODE_SUBAGENT_TOOLS.has(t.name)) {
      const input = isObj(t.input) ? t.input : {};
      const sub: SubagentEvent = {
        ...base,
        timestamp: call.timestamp,
        id: `${t.id}:subagent`,
        kind: "subagent",
        toolUseId: t.callId,
        subagentType: str(input.subagent_type) ?? str(input.agent),
        description: str(input.description),
      };
      const prompt = str(input.prompt);
      if (prompt) sub.prompt = this.cap(sub, prompt);
      this.push(sub);
    }

    if (!t.running && !t.isError) {
      const changeBase = { ...base, timestamp: call.completedAt ?? call.timestamp };
      fileChanges(t).forEach((c, i) => {
        const change: FileChangeEvent = {
          ...changeBase,
          id: `${t.id}:file${i ? `:${i}` : ""}`,
          kind: "file_change",
          toolUseId: t.callId,
          path: this.resolvePath(c.path, ownSessionId),
          operation: c.operation,
          linesAdded: c.added,
          linesRemoved: c.removed,
        };
        if (c.diff !== undefined) change.diff = this.cap(change, c.diff);
        this.push(change);
      });
      const input = isObj(t.input) ? t.input : {};
      const command = SHELL_TOOLS.has(t.name) && !call.isError ? str(input.command) : undefined;
      if (command) {
        const root = this.dirs.get(ownSessionId);
        const workdir = str(input.workdir);
        shellFileChanges(command, workdir ? this.resolvePath(workdir, ownSessionId) : root, root).forEach((c, i) => {
          this.push({
            ...changeBase,
            id: `${t.id}:file${i ? `:${i}` : ""}`,
            kind: "file_change",
            toolUseId: t.callId,
            path: c.path,
            operation: c.operation,
            via: "shell",
          });
        });
      }
    }
  }
}

type Base = { sessionId: string; timestamp: string; source: typeof SOURCE; agentId?: string };

interface Change {
  path: string;
  operation: FileOperation;
  diff?: string;
  added?: number;
  removed?: number;
}

const OPERATION: Record<string, FileOperation> = {
  add: "create",
  added: "create",
  create: "create",
  delete: "delete",
  deleted: "delete",
  update: "edit",
  modified: "edit",
  move: "edit",
};

/** File changes of a finished tool call, from the diffs OpenCode stores in its metadata. */
export function fileChanges(t: Pick<ToolCall, "name" | "input" | "metadata">): Change[] {
  const meta = t.metadata;
  // 2.x (edit, write, patch) and 1.x apply_patch: metadata.files = [{ file|filePath, patch, additions, deletions, status|type }]
  if (Array.isArray(meta.files) && meta.files.some(isObj)) {
    const out: Change[] = [];
    for (const f of meta.files.filter(isObj)) {
      const path = str(f.movePath) ?? str(f.filePath) ?? str(f.file);
      if (!path || f.more === true) continue;
      const diff = str(f.patch) ? hunksOnly(f.patch as string) : undefined;
      const counted = countDiff(diff);
      out.push({
        path,
        operation: OPERATION[str(f.status) ?? str(f.type) ?? ""] ?? (t.name === "write" ? "write" : "edit"),
        diff,
        added: num(f.additions) ?? counted.added,
        removed: num(f.deletions) ?? counted.removed,
      });
    }
    return out;
  }
  const path = filePathOf(t.input);
  if (!path) return [];
  // 1.x edit: metadata.filediff = { file, patch, additions, deletions } (older: metadata.diff)
  if (t.name === "edit" || t.name === "multiedit") {
    const fd = isObj(meta.filediff) ? meta.filediff : {};
    const patch = str(fd.patch) ?? str(meta.diff);
    const diff = patch ? hunksOnly(patch) : undefined;
    const counted = countDiff(diff);
    return [{ path: str(fd.file) ?? path, operation: "edit", diff, added: num(fd.additions) ?? counted.added, removed: num(fd.deletions) ?? counted.removed }];
  }
  // write: the whole new content
  if (t.name === "write") {
    const content = str(isObj(t.input) ? t.input.content : undefined);
    const lines = content === undefined ? undefined : content.replace(/\n$/, "").split("\n");
    const diff = lines ? [`@@ -0,0 +1,${lines.length} @@`, ...lines.slice(0, MAX_DIFF_LINES).map((l) => `+${l}`)] : undefined;
    if (lines && diff && lines.length > MAX_DIFF_LINES) diff.push(`… ${lines.length - MAX_DIFF_LINES} more lines`);
    return [{
      path,
      operation: meta.exists === false ? "create" : "write",
      diff: diff?.join("\n"),
      added: lines?.length,
      removed: meta.exists === false ? 0 : undefined,
    }];
  }
  return [];
}

/** Text of a 2.x tool result: `content` items, or the error message. */
function v2ToolOutput(state: Obj): string | undefined {
  const parts: string[] = [];
  if (Array.isArray(state.content)) {
    for (const c of state.content.filter(isObj)) {
      if (c.type === "text" && typeof c.text === "string") parts.push(c.text);
      else if (c.type === "file") parts.push(`[file ${str(c.name) ?? str(c.mime) ?? ""}]`.trim());
    }
  }
  if (isObj(state.error) && typeof state.error.message === "string") parts.push(state.error.message);
  else if (typeof state.error === "string") parts.push(state.error);
  return parts.length ? parts.join("\n") : undefined;
}

/** Parent of each session in the tree → agentId (undefined for the root). */
function agentIds(sessions: OcSessionRow[], rootId: string) {
  const out = new Map<string, string | undefined>();
  for (const s of sessions) out.set(s.id, s.id === rootId ? undefined : s.id);
  return out;
}

function parseV1(b: Builder, rows: Extract<OcRows, { layout: "v1" }>, rootId: string) {
  const agents = agentIds(rows.sessions, rootId);
  const partsByMessage = new Map<string, OcV1PartRow[]>();
  for (const p of rows.parts) {
    const list = partsByMessage.get(p.message_id);
    if (list) list.push(p);
    else partsByMessage.set(p.message_id, [p]);
  }
  for (const m of rows.messages) {
    const data = json(m.data);
    const time = isObj(data.time) ? data.time : {};
    const created = num(time.created) ?? m.time_created;
    const base: Base = { sessionId: rootId, timestamp: iso(created, m.time_created), source: SOURCE, agentId: agents.get(m.session_id) };
    const parts = (partsByMessage.get(m.id) ?? []).sort((a, b) => a.id.localeCompare(b.id));

    if (data.role === "user") {
      const texts = parts
        .map((p) => json(p.data))
        .filter((p) => p.type === "text" && !p.synthetic && !p.ignored)
        .map((p) => str(p.text) ?? "");
      b.text(base, m.id, "user_prompt", texts.join("\n"));
      continue;
    }
    if (data.role !== "assistant") continue;
    const model = str(data.modelID);
    b.usage(base, m.id, model, isObj(data.tokens) ? (data.tokens as RawTokens) : undefined, data.cost);
    if (isObj(data.error)) {
      const err = data.error as { name?: string; data?: { message?: string } };
      b.system(base, `${m.id}:error`, "api_error", err.data?.message ?? err.name);
    }
    for (const p of parts) {
      const d = json(p.data);
      const pt = isObj(d.time) ? d.time : {};
      const at: Base = { ...base, timestamp: iso(num(pt.start), created) };
      switch (d.type) {
        case "text":
          if (!d.synthetic && !d.ignored) b.text(at, p.id, "assistant_message", str(d.text) ?? "", model);
          break;
        case "reasoning":
          b.text(at, p.id, "thinking", str(d.text) ?? "");
          break;
        case "compaction":
          b.system(at, p.id, "compact_boundary");
          break;
        case "retry": {
          const err = isObj(d.error) ? (d.error as { data?: { message?: string } }) : undefined;
          b.system(at, p.id, "api_error", err?.data?.message);
          break;
        }
        case "tool": {
          const state = isObj(d.state) ? d.state : {};
          const st = isObj(state.time) ? state.time : {};
          const status = str(state.status);
          const start = num(st.start) ?? p.time_created;
          b.tool(base, {
            id: p.id,
            callId: str(d.callID) ?? p.id,
            name: str(d.tool) ?? "tool",
            input: state.input ?? {},
            output: status === "error" ? str(state.error) : str(state.output),
            isError: status === "error",
            running: status !== "completed" && status !== "error",
            metadata: isObj(state.metadata) ? state.metadata : {},
            start,
            end: num(st.end),
          }, m.session_id);
          break;
        }
      }
    }
  }
}

function parseV2(b: Builder, rows: Extract<OcRows, { layout: "v2" }>, rootId: string) {
  const agents = agentIds(rows.sessions, rootId);
  const partsByMessage = new Map<string, OcV2PartRow[]>();
  for (const p of rows.parts) {
    const list = partsByMessage.get(p.message_id);
    if (list) list.push(p);
    else partsByMessage.set(p.message_id, [p]);
  }
  for (const m of rows.messages) {
    const data = json(m.data);
    const time = isObj(data.time) ? data.time : {};
    const created = num(time.created) ?? m.time_created;
    const base: Base = { sessionId: rootId, timestamp: iso(created, m.time_created), source: SOURCE, agentId: agents.get(m.session_id) };
    switch (m.type) {
      case "user":
        b.text(base, m.id, "user_prompt", str(data.text) ?? "");
        break;
      case "shell": {
        // A command the user ran with `!`: shown as a shell tool call.
        const output = isObj(data.output) ? (str(data.output.text) ?? JSON.stringify(data.output)) : str(data.output);
        b.tool(base, {
          id: m.id,
          callId: m.id,
          name: "shell",
          input: { command: str(data.command) ?? "" },
          output,
          isError: typeof data.exit === "number" && data.exit !== 0,
          running: data.status === "running",
          metadata: {},
          start: created,
          end: num(time.completed),
        }, m.session_id);
        break;
      }
      case "compaction":
        b.system(base, m.id, "compact_boundary", str(data.summary)?.slice(0, 2000));
        b.usage(base, m.id, isObj(data.model) ? str(data.model.id) : undefined, data.tokens as RawTokens | undefined, data.cost);
        break;
      case "assistant": {
        const model = isObj(data.model) ? str(data.model.id) : undefined;
        b.usage(base, m.id, model, isObj(data.tokens) ? (data.tokens as RawTokens) : undefined, data.cost);
        if (isObj(data.error)) b.system(base, `${m.id}:error`, "api_error", str(data.error.message));
        const split = (partsByMessage.get(m.id) ?? []).sort((a, b) => a.ordinal - b.ordinal);
        const inline = Array.isArray(data.content) ? data.content.filter(isObj) : [];
        const content: { item: Obj; key: string; at: number }[] = [
          ...split.map((p) => ({ item: { ...json(p.data), type: json(p.data).type ?? p.type }, key: `${m.id}:${p.ordinal}`, at: p.time_created })),
          ...inline.map((item, i) => ({ item, key: `${m.id}:c${i}`, at: created })),
        ];
        for (const { item, key, at } of content) {
          const it = isObj(item.time) ? item.time : {};
          const t: Base = { ...base, timestamp: iso(num(it.created) ?? at, created) };
          if (item.type === "text") b.text(t, key, "assistant_message", str(item.text) ?? "", model);
          else if (item.type === "reasoning") b.text(t, key, "thinking", str(item.text) ?? "");
          else if (item.type === "tool") {
            const state = isObj(item.state) ? item.state : {};
            const status = str(state.status);
            const start = num(it.ran) ?? num(it.created) ?? at;
            b.tool(base, {
              id: key,
              callId: str(item.id) ?? key,
              name: str(item.name) ?? "tool",
              input: isObj(state.input) ? state.input : (state.input ?? {}),
              output: v2ToolOutput(state),
              isError: status === "error",
              running: status !== "completed" && status !== "error",
              metadata: isObj(state.metadata) ? state.metadata : {},
              start,
              end: num(it.completed),
            }, m.session_id);
          }
        }
        break;
      }
      case "skill":
        b.system(base, m.id, "informational", `Skill: ${str(data.name) ?? str(data.skill) ?? ""}`.trim());
        break;
    }
  }
}

/** Builds one session (root plus its subagent sessions) from database rows. */
export function buildOpenCodeSession(rootId: string, rows: OcRows, opts: OcParseOptions = {}) {
  const b = new Builder(opts);
  const rootDir = rows.sessions.find((s) => s.id === rootId)?.directory ?? undefined;
  for (const s of rows.sessions) {
    const dir = s.directory ?? rootDir;
    if (dir) b.dirs.set(s.id, dir);
  }
  if (rows.layout === "v1") parseV1(b, rows, rootId);
  else parseV2(b, rows, rootId);

  const root = rows.sessions.find((s) => s.id === rootId);
  const events = sortEvents(b.events);
  if (events.length) {
    events.unshift({
      id: `${rootId}:start`,
      kind: "session_start",
      sessionId: rootId,
      timestamp: events[0].timestamp,
      source: SOURCE,
      cwd: root?.directory ?? undefined,
      agentVersion: root?.version ?? undefined,
    });
  }
  const title = root?.title?.trim();
  const summary = summarize(rootId, events, {
    source: SOURCE,
    // OpenCode starts every session as "New session - <date>" until it generates a title.
    customTitle: title && !/^(New session|Child session) - \d{4}-/.test(title) ? title : undefined,
    cwd: root?.directory ?? undefined,
    agentVersion: root?.version ?? undefined,
    costUsd: b.hasCost ? b.costUsd : undefined,
  });
  if (!events.length && root?.time_created) {
    summary.startedAt = new Date(root.time_created).toISOString();
    summary.endedAt = new Date(root.time_updated ?? root.time_created).toISOString();
  }
  const session: ParsedSession = { summary, events };
  return { session, approxBytes: b.approxBytes };
}
