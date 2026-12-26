/**
 * Codex rollouts are append-only JSONL. response_item contains model messages
 * and paired calls/results. event_msg mirrors many of those items, but also
 * carries usage snapshots, interruptions, turn timing and the individual
 * commands and patches run inside an exec call.
 */
import path from "node:path";
import { capValue, toolResultText, type ParsedTranscript, type ParseOptions } from "../claude/parser";
import { emptyUsage, type FileChangeEvent, type SessionEvent, type SubagentEvent, type ToolCallEvent } from "../schema";
import { SHELL_TOOLS, shellCommand, shellFileChanges } from "../shell-files";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {};
const str = (v: unknown) => typeof v === "string" ? v : undefined;
const count = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0;

function decode(v: unknown) {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return v;
  }
}

function blocks(v: unknown): string {
  if (!Array.isArray(v)) return str(v) ?? "";
  return v.map((b) => str(obj(b).text)).filter(Boolean).join("\n");
}

const CONTEXT = /^\s*(?:# AGENTS\.md instructions for |<(?:environment_context|permissions instructions|user_instructions|subagent_notification|turn_aborted|skill|INSTRUCTIONS)\b)/i;

type MessageKind = "user_prompt" | "assistant_message" | "thinking";
function message(p: Obj): { kind: MessageKind; text?: string } | undefined {
  switch (p.type) {
    case "user_message":
      return { kind: "user_prompt", text: str(p.message) };
    case "agent_message":
      return { kind: "assistant_message", text: str(p.message) };
    case "agent_reasoning":
      return { kind: "thinking", text: str(p.text) };
    case "reasoning":
      return { kind: "thinking", text: blocks(p.summary) };
    case "message": {
      const text = blocks(p.content);
      if (p.role === "assistant") return { kind: "assistant_message", text };
      // Codex sends project instructions, context and notifications as user-role messages.
      if (p.role !== "user" || CONTEXT.test(text)) return;
      return { kind: "user_prompt", text };
    }
  }
}

function toolInput(p: Obj): unknown {
  if (p.type === "custom_tool_call") return { input: p.input };
  if (p.type === "local_shell_call") return p.action;
  return decode(p.arguments) ?? {};
}

function toolOutput(p: Obj) {
  // Older shell calls and apply_patch wrap the output and exit code in JSON.
  const value = typeof p.output === "string" && p.output.startsWith("{") ? decode(p.output) : p.output;
  const data = obj(value);
  const output = Array.isArray(p.output)
    ? p.output.map((b) => obj(b).type === "input_text" ? { type: "text", text: b.text } : b)
    : p.output;
  const text = str(data.output) ?? toolResultText(output);
  const code = obj(data.metadata).exit_code ?? data.exit_code ??
    /^(?:Process exited with code|Exit code:)\s*(-?\d+)/im.exec(text)?.[1];
  const failed = code != null ? Number(code) !== 0 : data.success === false || Boolean(data.error) ||
    /^(?:apply_patch (?:verification )?failed|Failed to (?:apply|read file|write file)|unsupported (?:custom tool |tool )?call|execution error|exec_command failed|aborted by user|Error:)/i.test(text);
  const success = Number(code) === 0 || data.success === true || /^(?:Success\. Updated the following files|Done!?$|ok$)/im.test(text);
  return { text, failed, success, childId: str(data.agent_id) };
}

type Change = Pick<FileChangeEvent, "path" | "operation" | "linesAdded" | "linesRemoved" | "diff" | "truncated" | "via">;

const resolveFile = (file: string, cwd?: string) =>
  !cwd || path.isAbsolute(file) || /^[A-Za-z]:[\\/]/.test(file) ? file : path.join(cwd, file);

function commandChanges(args: Obj, root?: string): Change[] {
  const command = shellCommand(args);
  if (!command) return [];
  const dir = str(args.workdir) ?? str(args.cwd);
  return shellFileChanges(command, dir ? resolveFile(dir, root) : root, root).map((c) => ({ ...c, via: "shell" }));
}

function addDiffLine(change: Change, line: string, limit: number) {
  if (line.startsWith("+")) change.linesAdded = (change.linesAdded ?? 0) + 1;
  if (line.startsWith("-")) change.linesRemoved = (change.linesRemoved ?? 0) + 1;
  if (change.truncated) return;
  const diff = change.diff ? change.diff + "\n" + line : line;
  if (diff.length > limit) change.truncated = true;
  change.diff = diff.slice(0, limit);
}

/** Split before capping the input so even the last file of a large patch is counted. */
function patchChanges(patch: string, cwd: string | undefined, limit: number): Change[] {
  const changes: Change[] = [];
  let change: Change | undefined;
  for (const line of patch.split(/\r?\n/)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      change = {
        path: resolveFile(header[2], cwd),
        operation: header[1] === "Add" ? "create" : header[1] === "Delete" ? "delete" : "edit",
      };
      if (change.operation !== "delete") change.linesAdded = change.linesRemoved = 0;
      changes.push(change);
    } else if (change && line.startsWith("*** Move to: ")) {
      change.path = resolveFile(line.slice("*** Move to: ".length), cwd);
    } else if (change && /^[+\- @]/.test(line)) {
      addDiffLine(change, line, limit);
    }
  }
  return changes;
}

/** FileChange items already have per-file content or unified diff hunks. */
function itemChanges(files: Obj, cwd: string | undefined, limit: number): Change[] {
  const changes: Change[] = [];
  for (const [file, value] of Object.entries(files)) {
    const data = obj(value);
    const path = resolveFile(str(data.move_path) || file, cwd);
    if (data.type === "delete") {
      changes.push({ path, operation: "delete" });
      continue;
    }
    if (data.type !== "add" && data.type !== "update") continue;
    const added = data.type === "add";
    const change: Change = { path, operation: added ? "create" : "edit", linesAdded: 0, linesRemoved: 0 };
    const text = str(added ? data.content : data.unified_diff);
    if (text) {
      for (const line of text.replace(/\r?\n$/, "").split(/\r?\n/)) {
        addDiffLine(change, added ? "+" + line : line, limit);
      }
    }
    changes.push(change);
  }
  return changes;
}

type Base = Pick<SessionEvent, "id" | "sessionId" | "timestamp" | "agentId" | "source">;
type Pending = { call: ToolCallEvent; index: number; changes?: Change[]; sub?: SubagentEvent; subIndex?: number };

export class CodexParser {
  approxBytes = 0;
  private readonly transcript: Required<ParsedTranscript> = { events: [], meta: { source: "codex" }, invalidLines: 0, omittedLines: 0 };
  private readonly pending = new Map<string, Pending>();
  private readonly toolIds = new Set<string>();
  private readonly limit: number;
  private sawSessionMeta = false;
  private model?: string;
  private totals = emptyUsage();
  private previous?: { kind: string; text: string; origin: string };

  constructor(private readonly opts: ParseOptions & { sessionId: string }) {
    this.limit = opts.textLimit ?? 32 * 1024;
  }

  result() {
    return this.transcript;
  }

  private push(e: SessionEvent) {
    this.approxBytes += 300;
    this.transcript.events.push(e);
  }

  private cap(e: SessionEvent, text: string) {
    this.approxBytes += Math.min(text.length, this.limit) * 2;
    if (text.length <= this.limit) return text;
    e.truncated = true;
    return text.slice(0, this.limit) + "\n… (more characters not loaded)";
  }

  private base(timestamp: string, offset: number): Base {
    const { sessionId, agentId } = this.opts;
    // Offsets remain stable across appends and also locate uncapped text on demand.
    return { id: `${agentId ?? "main"}:${offset}`, sessionId, agentId, timestamp, source: "codex" };
  }

  private usage(base: Base, total: unknown, last: unknown) {
    // Rate-limit updates can repeat a snapshot. Newer clients also log the
    // same totals in token_usage_record. Take only the increase per counter.
    const u = obj(total ?? last);
    if (typeof u.input_tokens !== "number") return;
    const cacheRead = count(u.cached_input_tokens);
    const cacheCreation = count(u.cache_write_input_tokens);
    const usage = {
      input: Math.max(0, u.input_tokens - cacheRead - cacheCreation),
      cacheRead, cacheCreation,
      output: count(u.output_tokens),
      thinking: count(u.reasoning_output_tokens),
    };
    for (const key of Object.keys(usage) as (keyof typeof usage)[]) {
      const current = usage[key];
      if (total) usage[key] = Math.max(0, current - this.totals[key]);
      this.totals[key] = total ? current : this.totals[key] + current;
    }
    if (Object.values(usage).some(Boolean)) {
      this.push({ ...base, kind: "token_usage", messageId: base.id, model: this.model, usage });
    }
  }

  private addCall(base: Base, toolUseId: string, name: string, input: unknown) {
    if (this.toolIds.has(toolUseId)) return;
    this.toolIds.add(toolUseId);
    const hit = { cut: false };
    const call: ToolCallEvent = { ...base, kind: "tool_call", toolUseId, name, input: capValue(input, this.limit, hit) };
    if (hit.cut) call.truncated = true;
    this.approxBytes += (JSON.stringify(call.input)?.length ?? 0) * 2;
    this.push(call);
    return call;
  }

  private start(base: Base, p: Obj) {
    const name = p.type === "local_shell_call" ? "local_shell" : str(p.name);
    const toolUseId = str(p.call_id) ?? str(p.id);
    if (!name || !toolUseId) return;
    const input = toolInput(p);
    const call = this.addCall(base, toolUseId, name, input);
    if (!call) return;
    if (typeof p.id === "string") this.toolIds.add(p.id);
    const pending: Pending = { call, index: this.transcript.events.length - 1 };
    this.pending.set(toolUseId, pending);
    const args = obj(input);
    if (name === "apply_patch") {
      const patch = str(args.input) ?? str(args.patch) ?? str(input);
      if (patch) pending.changes = patchChanges(patch, this.transcript.meta.cwd, this.limit);
    } else if (SHELL_TOOLS.has(name)) {
      pending.changes = commandChanges(args, this.transcript.meta.cwd);
    }
    if (name === "spawn_agent") {
      const sub: SubagentEvent = {
        ...base, id: base.id + ":subagent", kind: "subagent", toolUseId, subagentType: str(args.agent_type),
      };
      const prompt = str(args.message) ?? blocks(args.items);
      if (prompt) sub.prompt = this.cap(sub, prompt);
      pending.sub = sub;
      pending.subIndex = this.transcript.events.length;
      this.push(sub);
    }
  }

  private finish(timestamp: string, p: Obj, omittedBytes?: number) {
    const id = str(p.call_id);
    const pending = id && this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    const { changes, sub, subIndex } = pending;
    // Older session snapshots and the secret masker reuse events by identity.
    // Publish a new object for a result that arrived on a later poll.
    const call = { ...pending.call };
    this.transcript.events[pending.index] = call;
    const result = toolOutput(p);
    call.output = this.cap(call, result.text);
    call.completedAt = timestamp;
    call.durationMs = Math.max(0, Date.parse(timestamp) - Date.parse(call.timestamp));
    call.isError = result.failed;
    if (sub && subIndex !== undefined && result.childId) {
      this.transcript.events[subIndex] = { ...sub, childId: result.childId };
    }
    if (omittedBytes) {
      call.truncated = true;
      call.omittedField = "output";
      call.omittedBytes = omittedBytes;
      return;
    }
    if (!changes || call.isError || !result.success) return;
    this.pushChanges(call, changes, timestamp);
  }

  private pushChanges(call: ToolCallEvent, changes: Change[], timestamp: string) {
    changes.forEach((change, i) => {
      this.approxBytes += (change.diff?.length ?? 0) * 2;
      this.push({
        ...change, id: call.id + ":file:" + i, sessionId: call.sessionId, source: "codex",
        agentId: call.agentId, timestamp, kind: "file_change", toolUseId: call.toolUseId,
      });
    });
  }

  // Nested executions have their own IDs and may finish after the outer exec
  // returns. Direct tool calls can also be mirrored here with the same ID.
  private completedItem(base: Base, item: Obj) {
    const id = str(item.id);
    if (!id || (item.type !== "CommandExecution" && item.type !== "FileChange")) return;
    const command = item.type === "CommandExecution";
    const files = obj(item.changes);
    const input = command ? { command: item.command, cwd: item.cwd } : { files: Object.keys(files) };
    const call = this.addCall(base, id, command ? "exec_command" : "apply_patch", input);
    if (!call) return;
    call.completedAt = base.timestamp;
    call.isError = item.status !== "completed" || (typeof item.exit_code === "number" && item.exit_code !== 0);
    if (command) {
      const duration = obj(item.duration);
      const ms = Math.round(count(duration.secs) * 1000 + count(duration.nanos) / 1e6);
      const start = new Date(Date.parse(base.timestamp) - ms);
      if (typeof duration.secs === "number" && Number.isFinite(start.getTime())) {
        call.timestamp = start.toISOString();
        call.durationMs = ms;
      }
      call.output = this.cap(call, str(item.aggregated_output) ?? "");
      if (!call.isError) this.pushChanges(call, commandChanges(item, this.transcript.meta.cwd), base.timestamp);
    } else {
      call.output = this.cap(call, [str(item.stdout), str(item.stderr)].filter(Boolean).join("\n"));
      if (!call.isError) this.pushChanges(call, itemChanges(files, this.transcript.meta.cwd, this.limit), base.timestamp);
    }
  }

  addOversized(head: string, tail: string, bytes: number, offset: number) {
    this.transcript.omittedLines++;
    const type = /"type"\s*:\s*"((?:function|custom_tool)_call(?:_output)?)"/.exec(head)?.[1];
    const timestamp = /"timestamp"\s*:\s*"([^"]+)"/.exec(head)?.[1];
    const call_id = /"call_id"\s*:\s*"([^"]+)"/.exec(head + tail)?.[1];
    if (!timestamp || !type || !call_id) return;
    const note = `(not loaded: transcript line of ${bytes} bytes exceeds the line limit)`;
    if (type.endsWith("_output")) return this.finish(timestamp, { call_id, output: note }, bytes);
    const name = /"name"\s*:\s*"([^"]+)"/.exec(head)?.[1];
    if (!name) return;
    this.toolIds.add(call_id);
    const call: ToolCallEvent = {
      ...this.base(timestamp, offset), kind: "tool_call", name, toolUseId: call_id, input: { note },
      truncated: true, omittedBytes: bytes, omittedField: "input",
    };
    this.pending.set(call_id, { call, index: this.transcript.events.length });
    this.push(call);
  }

  addLine(line: string, offset: number) {
    let record: Obj;
    try {
      record = obj(JSON.parse(line));
    } catch {
      this.transcript.invalidLines++;
      return;
    }
    const p = obj(record.payload);
    const { meta } = this.transcript;
    if (record.type === "session_meta") {
      // A fork can copy its parent's headers after its own first header.
      // Keep the rollout's identity, including across incremental reads.
      if (this.sawSessionMeta) return;
      this.sawSessionMeta = true;
      const start = str(p.timestamp) ?? str(record.timestamp);
      if (start && Number.isFinite(Date.parse(start))) meta.startedAt = start;
      meta.cwd = str(p.cwd);
      meta.gitBranch = str(obj(p.git).branch);
      meta.agentVersion = str(p.cli_version);
      return;
    }
    if (record.type === "turn_context") {
      // Historical turn contexts must not supply a missing fork cwd.
      const contextAt = str(record.timestamp);
      if (!meta.startedAt || !contextAt || Date.parse(contextAt) >= Date.parse(meta.startedAt)) {
        meta.cwd ??= str(p.cwd);
      }
      this.model = str(p.model) ?? this.model;
      return;
    }
    const timestamp = str(record.timestamp);
    if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return;
    const base = this.base(timestamp, offset);
    if (record.type === "token_usage_record") return this.usage(base, p.thread_token_usage, p.usage);
    if (record.type !== "response_item" && record.type !== "event_msg") return;

    const m = message(p);
    if (m?.text?.trim()) {
      const text = m.text;
      const prev = this.previous;
      this.previous = undefined;
      if (prev?.kind === m.kind && prev.origin !== record.type && prev.text === text.slice(0, this.limit)) return;
      this.previous = { kind: m.kind, origin: record.type, text: text.slice(0, this.limit) };
      const e: Extract<SessionEvent, { kind: MessageKind }> = { ...base, kind: m.kind, text: "" };
      if (e.kind === "assistant_message") e.model = this.model;
      e.text = this.cap(e, text);
      this.push(e);
      return;
    }
    switch (p.type) {
      case "item_completed":
        return this.completedItem(base, obj(p.item));
      case "token_count": {
        const info = obj(p.info);
        return this.usage(base, info.total_token_usage, info.last_token_usage);
      }
      case "web_search_call": {
        const toolUseId = str(p.id) ?? base.id;
        this.start(base, { name: "web_search", call_id: toolUseId, arguments: p.action });
        this.finish(timestamp, { call_id: toolUseId, output: p.status === "failed" ? "Error: web search failed" : p.status });
        break;
      }
      case "function_call":
      case "custom_tool_call":
      case "local_shell_call":
        return this.start(base, p);
      case "function_call_output":
      case "custom_tool_call_output":
        return this.finish(timestamp, p);
      case "turn_aborted":
      case "error": {
        const e: SessionEvent = { ...base, kind: "system", subtype: p.type === "error" ? "api_error" : "interrupted" };
        const text = str(p.message) ?? str(p.reason);
        if (text) e.text = this.cap(e, text);
        this.push(e);
        break;
      }
      case "task_complete":
        if (typeof p.duration_ms === "number") {
          this.push({ ...base, kind: "system", subtype: "turn_duration", durationMs: p.duration_ms });
        }
        break;
    }
  }
}
