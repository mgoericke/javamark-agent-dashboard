/**
 * Codex rollouts are append-only JSONL. response_item contains model messages
 * and paired calls/results. event_msg mirrors many of those items, but also
 * carries usage snapshots, interruptions, turn timing and the individual
 * commands and patches run inside an exec call.
 */
import { hash } from "node:crypto";
import path from "node:path";
import { copyText, shortenedText } from "../limits";
import { ideFileChanges } from "../claude/ide-tools";
import { capValue, toolResultText, type ParsedTranscript, type ParseOptions } from "../claude/parser";
import { emptyUsage, type FileChangeEvent, type SessionEvent, type SubagentEvent, type TestOutcome, type ToolCallEvent } from "../schema";
import { SHELL_TOOLS, shellCommand, shellFileChanges } from "../shell-files";
import { detectTestCommand, parseTestOutput, testOutcome } from "../test-runs";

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

export function splitOutput(text: string) {
  const marker = /^Output:\r?\n/m.exec(text);
  if (!marker) return { header: "", body: text };
  const start = marker.index + marker[0].length;
  return { header: text.slice(0, start), body: text.slice(start) };
}

export function toolOutput(p: Obj) {
  // Older shell calls and apply_patch wrap the output and exit code in JSON.
  const value = typeof p.output === "string" && p.output.startsWith("{") ? decode(p.output) : p.output;
  const data = obj(value);
  const output = Array.isArray(p.output)
    ? p.output.map((b) => obj(b).type === "input_text" ? { type: "text", text: b.text } : b)
    : p.output;
  const text = str(data.output) ?? toolResultText(output);
  // Only the wrapper reports process state. A program can print its own
  // "Exit code:" lines after the Output marker.
  const parts = splitOutput(text);
  const header = parts.header || text;
  const code = obj(data.metadata).exit_code ?? data.exit_code ?? p.exit_code ??
    /^(?:Process exited with code|Exit code:)\s*(-?\d+)/im.exec(header)?.[1];
  const failed = data.success === false || Boolean(data.error) || data.isError === true || data.is_error === true ||
    (code != null ? Number(code) !== 0 :
      /^(?:apply_patch (?:verification )?failed|Failed to (?:apply|read file|write file)|unsupported (?:custom tool |tool )?call|execution error|exec_command failed|aborted by user|tool call error:|Error:)/i.test(text));
  const success = Number(code) === 0 || data.success === true || data.isError === false || data.is_error === false ||
    /^(?:Success\. Updated the following files|Done!?$|ok$)/im.test(text);
  const processId = code == null ? /^Process running with session ID (\d+)/im.exec(header)?.[1] : undefined;
  const body = processId && !parts.header ? "" : parts.body;
  return { text, body, failed, success, childId: str(data.agent_id), processId, exited: code != null };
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

const eventPrefix = (agentId?: string) => (agentId ?? "main") + ":";

export function codexOffset(eventId: string, agentId?: string) {
  const prefix = eventPrefix(agentId);
  if (!eventId.startsWith(prefix)) return;
  const match = /^(\d+)(?::subagent)?$/.exec(eventId.slice(prefix.length));
  if (match && Number.isSafeInteger(Number(match[1]))) return Number(match[1]);
}

type Base = Pick<SessionEvent, "id" | "sessionId" | "timestamp" | "agentId" | "source">;
const omittedNote = (bytes: number) => "(not loaded: transcript line of " + bytes + " bytes exceeds the line limit)";

function omitOutput(call: ToolCallEvent, bytes: number) {
  call.output = omittedNote(bytes);
  call.omittedField = "output";
  call.omittedBytes = bytes;
  call.truncated = true;
}

type Pending = {
  call: ToolCallEvent;
  index: number;
  changes?: Change[];
  itemId?: string;
  processId?: string;
  partial?: { preview: string; length: number; outcome?: TestOutcome; suffix: string };
  omittedBytes?: number;
  pollFor?: Pending;
};

/** On-demand reads remember positions, never the contents of prior polls. */
export type OutputReplay = {
  offsets: number[];
  length: number;
  omitted?: { offset: number; bytes: number };
  aggregate?: boolean;
};

export class CodexParser {
  approxBytes = 0;
  private readonly transcript: Required<ParsedTranscript> = { events: [], meta: { source: "codex" }, invalidLines: 0, omittedLines: 0 };
  private readonly pending = new Map<string, Pending>();
  private readonly running = new Map<string, Pending>();
  private readonly spawns = new Map<string, { index: number; itemId?: string }>();
  private readonly toolIds = new Map<string, number>();
  // A later command item can correct an earlier exit without shifting the
  // event indexes used by still-running tools or changing a previous snapshot.
  private readonly shellWrites = new Map<string, boolean>();
  private readonly limit: number;
  private sawSessionMeta = false;
  private model?: string;
  private totals = emptyUsage();
  private previous?: { kind: MessageKind; digest: string; origin: string };

  constructor(private readonly opts: ParseOptions & {
    sessionId: string;
    replay?: OutputReplay;
  }) {
    this.limit = opts.textLimit ?? 32 * 1024;
  }

  result() {
    if (this.shellWrites.values().some((confirmed) => !confirmed)) {
      const events = this.transcript.events.filter(e => e.kind !== "file_change" || this.shellWrites.get(e.toolUseId) !== false);
      return { ...this.transcript, events };
    }
    return this.transcript;
  }

  private push(e: SessionEvent) {
    if (this.opts.parentAgentId) e.parentAgentId = this.opts.parentAgentId;
    this.approxBytes += 300;
    this.transcript.events.push(e);
  }

  private cap(e: SessionEvent, text: string, omitted = 0) {
    this.approxBytes += Math.min(text.length, this.limit) * 2;
    if (text.length + omitted <= this.limit) return text;
    e.truncated = true;
    return shortenedText(text, this.limit, omitted);
  }

  private base(timestamp: string, offset: number): Base {
    const { sessionId, agentId } = this.opts;
    // Offsets remain stable across appends and also locate uncapped text on demand.
    return { id: eventPrefix(agentId) + offset, sessionId, agentId, timestamp, source: "codex" };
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
    this.toolIds.set(toolUseId, this.transcript.events.length);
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
    const pollFor = name === "write_stdin" ? this.running.get(String(obj(input).session_id)) : undefined;
    const replayPoll = this.opts.replay && this.transcript.events.length > 0;
    if (replayPoll && !pollFor) return;
    // On-demand reads only need the matching poll IDs, never the poll events.
    const call = replayPoll ? { ...base, kind: "tool_call" as const, toolUseId, name, input: {} }
      : this.addCall(base, toolUseId, name, input);
    if (!call) return;
    const pending: Pending = { call, index: this.transcript.events.length - 1, itemId: str(p.id), pollFor };
    this.pending.set(toolUseId, pending);
    if (pending.itemId) this.pending.set(pending.itemId, pending);
    if (replayPoll) return;
    if (pending.itemId) this.toolIds.set(pending.itemId, pending.index);
    const args = obj(input);
    if (name === "apply_patch") {
      const patch = str(args.input) ?? str(args.patch) ?? str(input);
      if (patch) pending.changes = patchChanges(patch, this.transcript.meta.cwd, this.limit);
    } else if (SHELL_TOOLS.has(name)) {
      pending.changes = commandChanges(args, this.transcript.meta.cwd);
    } else if (name.startsWith("mcp__")) {
      pending.changes = ideFileChanges(name, input, this.transcript.meta.cwd).map((change) => {
        if (!change.diff || change.diff.length <= this.limit) return change;
        return { ...change, diff: copyText(change.diff.slice(0, this.limit)), truncated: true };
      });
    }
    if (name === "spawn_agent") {
      const sub: SubagentEvent = {
        ...base, id: base.id + ":subagent", kind: "subagent", toolUseId,
      };
      const label = str(args.task_name) ?? str(args.agent_type);
      if (label) sub.subagentType = this.cap(sub, label);
      const prompt = str(args.message) ?? blocks(args.items);
      if (prompt) sub.prompt = this.cap(sub, prompt);
      // Either ID can appear on the activity item, even after the call has returned.
      const spawn = { index: this.transcript.events.length, itemId: pending.itemId };
      this.spawns.set(toolUseId, spawn);
      if (spawn.itemId) this.spawns.set(spawn.itemId, spawn);
      this.push(sub);
    }
  }

  private linkChild(id: string, childId: string) {
    const spawn = this.spawns.get(id);
    if (!spawn) return;
    const sub = this.transcript.events[spawn.index];
    if (sub.kind !== "subagent") return;
    this.transcript.events[spawn.index] = { ...sub, childId };
    this.spawns.delete(sub.toolUseId);
    if (spawn.itemId) this.spawns.delete(spawn.itemId);
  }

  private setOutput(call: ToolCallEvent, text: string) {
    if (text.length > this.limit && !this.opts.summaryOnly && SHELL_TOOLS.has(call.name)) {
      const runner = detectTestCommand(shellCommand(call.input) ?? "");
      if (runner) call.testOutcome = testOutcome(runner, text);
    }
    call.output = this.cap(call, text);
  }

  private appendOutput(command: Pending, body: string, final = false) {
    if (this.opts.summaryOnly || this.opts.replay) return;
    const partial = command.partial ??= { preview: "", length: 0, suffix: "" };
    const prefix = copyText(body.slice(0, this.limit - partial.preview.length));
    partial.preview += prefix;
    partial.length += body.length;
    this.approxBytes += prefix.length * 2;

    const runner = detectTestCommand(shellCommand(command.call.input) ?? "");
    if (!runner) return;
    // Keep an unfinished line separate from the preview so a summary split
    // across polls still parses when the display prefix has already filled.
    const text = partial.suffix + body;
    let split = final ? text.length : text.lastIndexOf("\n") + 1;
    // The wrapper sometimes strips the last newline of a complete summary.
    if (split < text.length && parseTestOutput(text.slice(Math.max(split, text.length - 2048))).status) split = text.length;
    const suffix = copyText(text.slice(Math.max(split, text.length - 2048)));
    this.approxBytes += (suffix.length - partial.suffix.length) * 2;
    partial.suffix = suffix;
    partial.outcome = testOutcome(runner, text.slice(0, split), partial.outcome);
  }

  /** The process may never exit, so show what it printed until then. */
  private showPartial(command: Pending) {
    if (this.opts.summaryOnly || this.opts.replay) return;
    const { preview = "", length = 0 } = command.partial ?? {};
    // A new object, as for results: snapshots and the secret masker reuse events by identity.
    const call = { ...command.call };
    if (command.omittedBytes && !preview) call.partialOutput = omittedNote(command.omittedBytes);
    else if (length > this.limit) {
      call.partialOutput = shortenedText(preview, this.limit, length - preview.length);
      call.truncated = true;
    } else call.partialOutput = preview;
    command.call = call;
    this.transcript.events[command.index] = call;
  }

  private finish(timestamp: string, p: Obj, offset: number, omittedBytes?: number) {
    const id = str(p.call_id);
    if (!id) return;
    const pending = this.pending.get(id);
    if (!pending) {
      // The command item sometimes reports only the exit status. Its function
      // result supplies stdout later, without changing that recorded exit.
      const index = this.toolIds.get(id);
      if (index === undefined) return;
      const previous = this.transcript.events[index];
      if (previous.kind !== "tool_call" || previous.name !== "exec_command" || previous.output !== "") return;
      const call = { ...previous };
      const result = toolOutput(p);
      if (omittedBytes) omitOutput(call, omittedBytes);
      else this.setOutput(call, result.processId ? result.body : result.text);
      this.transcript.events[index] = call;
      return;
    }
    const result = toolOutput(p);
    const command = pending.pollFor ?? pending;
    const { replay } = this.opts;
    // exec_command can yield while the process keeps running. The terminal
    // result arrives as a CommandExecution or a subsequent write_stdin poll.
    if (command.call.name === "exec_command" && result.processId && this.pending.has(command.call.toolUseId)) {
      command.processId = result.processId;
      this.running.set(result.processId, command);
      if (omittedBytes) {
        command.omittedBytes ??= omittedBytes;
        if (replay) replay.omitted ??= { offset, bytes: omittedBytes };
      } else if (replay && result.body) {
        replay.offsets.push(offset);
        replay.length += result.body.length;
      } else this.appendOutput(command, result.body);
      this.showPartial(command);
      if (command === pending) return;
    }
    if (pending.pollFor && result.exited) {
      if (this.pending.has(command.call.toolUseId)) this.complete(command, timestamp, result, omittedBytes);
      // The poll successfully read the process's exit, even if the command failed.
      result.failed = false;
    }
    this.complete(pending, timestamp, result, omittedBytes);
  }

  private complete(pending: Pending, timestamp: string, result: {
    text: string; failed: boolean; success: boolean; childId?: string; body?: string;
  }, omittedBytes?: number) {
    const id = pending.call.toolUseId;
    this.pending.delete(id);
    if (pending.itemId) this.pending.delete(pending.itemId);
    if (pending.processId) this.running.delete(pending.processId);
    if (this.opts.replay && pending.pollFor) return;
    // Older session snapshots and the secret masker reuse events by identity.
    // Publish a new object for a result that arrived on a later poll.
    const call = { ...pending.call };
    delete call.partialOutput;
    this.transcript.events[pending.index] = call;
    call.completedAt = timestamp;
    call.durationMs = Math.max(0, Date.parse(timestamp) - Date.parse(call.timestamp));
    call.isError = result.failed;
    if (result.childId) this.linkChild(id, result.childId);

    // A CommandExecution already has the whole output. Only poll-only exits
    // need the previous stdout chunks inserted after the final status header.
    if (!omittedBytes && result.body !== undefined && (pending.partial || pending.omittedBytes)) {
      this.appendOutput(pending, result.body, true);
    }
    const partial = pending.partial;
    if (result.body !== undefined) omittedBytes ??= pending.omittedBytes;
    if (omittedBytes) {
      omitOutput(call, omittedBytes);
      if (partial?.outcome?.status === "fail") call.testOutcome = partial.outcome;
    } else if (partial && result.body !== undefined) {
      const header = result.text.slice(0, result.text.length - result.body.length);
      call.output = this.cap(call, header + partial.preview, partial.length - partial.preview.length);
      call.testOutcome = partial.outcome;
    } else this.setOutput(call, result.text);
    if (partial) {
      this.approxBytes -= (partial.preview.length + partial.suffix.length) * 2;
      pending.partial = undefined;
    }
    if (pending.changes && !call.isError && result.success) this.pushChanges(call, pending.changes, timestamp);
  }

  /** Limit on-demand output reads to records that can complete this call. */
  matchesResult(id: string, raw: string) {
    const pending = this.pending.get(id);
    if (pending?.processId && raw.includes("write_stdin") && raw.includes(pending.processId)) return true;
    if (raw.includes("CommandExecution")) {
      for (const key of this.toolIds.keys()) if (raw.includes(key)) return true;
    }
    if (raw.includes("_call_output")) {
      for (const key of this.pending.keys()) if (raw.includes(key)) return true;
      const first = this.transcript.events[0];
      if (first?.kind === "tool_call" && first.output === "") {
        for (const key of this.toolIds.keys()) if (raw.includes(key)) return true;
      }
    }
    return false;
  }

  private pushChanges(call: ToolCallEvent, changes: Change[], timestamp: string) {
    if (this.opts.replay || !changes.length) return;
    if (call.name === "exec_command") this.shellWrites.set(call.toolUseId, true);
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
  private completedItem(base: Base, item: Obj, omittedBytes?: number) {
    const id = str(item.id);
    // Recent spawn results only contain task_name. The activity item carries
    // the thread ID and can arrive before or after the function output.
    if (id && item.type === "SubAgentActivity" && item.kind === "started" && typeof item.agent_thread_id === "string") {
      return this.linkChild(id, item.agent_thread_id);
    }
    if (!id || (item.type !== "CommandExecution" && item.type !== "FileChange")) return;
    const command = item.type === "CommandExecution";
    const failed = (item.status != null && item.status !== "completed") || (typeof item.exit_code === "number" && item.exit_code !== 0);
    const success = !failed && (item.status === "completed" || item.exit_code === 0);
    const direct = this.pending.get(id);
    const index = this.toolIds.get(id);
    if (this.opts.replay && this.transcript.events.length && index === undefined) return;
    const text = str(item.aggregated_output) ?? "";
    const aggregate = Boolean(text || omittedBytes);
    if (this.opts.replay && command && aggregate) this.opts.replay.aggregate = true;
    if (command && direct?.call.name === "exec_command") {
      return this.complete(direct, base.timestamp, { text, failed, success, body: aggregate ? undefined : "" }, omittedBytes);
    }
    // A mirror can follow the abbreviated function result, including across
    // appends. Replace only the matching command and never count it twice.
    if (command && index !== undefined) {
      const previous = this.transcript.events[index];
      if (previous.kind !== "tool_call" || previous.name !== "exec_command") return;
      const call = { ...previous, isError: failed || (!success && previous.isError) };
      this.transcript.events[index] = call;
      if (this.shellWrites.has(call.toolUseId)) this.shellWrites.set(call.toolUseId, !call.isError);
      else if (success && !this.opts.replay) {
        this.pushChanges(call, commandChanges(obj(call.input), this.transcript.meta.cwd), base.timestamp);
      }
      if (!aggregate) return;
      if (previous.omittedField === "output") {
        delete call.omittedField;
        delete call.omittedBytes;
      }
      delete call.testOutcome;
      if (omittedBytes) omitOutput(call, omittedBytes);
      else this.setOutput(call, text);
      return;
    }
    const files = obj(item.changes);
    const input = omittedBytes ? { note: omittedNote(omittedBytes) }
      : command ? { command: item.command, cwd: item.cwd } : { files: Object.keys(files) };
    const call = this.addCall(base, id, command ? "exec_command" : "apply_patch", input);
    if (!call) return;
    call.completedAt = base.timestamp;
    call.isError = failed;
    if (omittedBytes) return omitOutput(call, omittedBytes);
    if (command) {
      const duration = obj(item.duration);
      const ms = Math.round(count(duration.secs) * 1000 + count(duration.nanos) / 1e6);
      const start = new Date(Date.parse(base.timestamp) - ms);
      if (typeof duration.secs === "number" && Number.isFinite(start.getTime())) {
        call.timestamp = start.toISOString();
        call.durationMs = ms;
      }
      this.setOutput(call, text);
      if (success) this.pushChanges(call, commandChanges(item, this.transcript.meta.cwd), base.timestamp);
    } else {
      call.output = this.cap(call, [str(item.stdout), str(item.stderr)].filter(Boolean).join("\n"));
      if (success) this.pushChanges(call, itemChanges(files, this.transcript.meta.cwd, this.limit), base.timestamp);
    }
  }

  addOversized(head: string, tail: string, bytes: number, offset: number) {
    this.transcript.omittedLines++;
    const type = /"type"\s*:\s*"((?:function|custom_tool)_call(?:_output)?)"/.exec(head)?.[1];
    const timestamp = /"timestamp"\s*:\s*"([^"]+)"/.exec(head)?.[1];
    const call_id = /"call_id"\s*:\s*"([^"]+)"/.exec(head + tail)?.[1];
    if (!timestamp) return;
    // A nested command or patch is a single item, with no separate call line.
    const nested = /"item"\s*:\s*\{/.exec(head);
    if (nested && /"type"\s*:\s*"item_completed"/.test(head)) {
      const item = head.slice(nested.index) + tail;
      const kind = /"type"\s*:\s*"(CommandExecution|FileChange)"/.exec(item)?.[1];
      const id = /"id"\s*:\s*"([^"]+)"/.exec(item)?.[1];
      const status = /"status"\s*:\s*"([^"]+)"/.exec(item)?.[1];
      const code = /"exit_code"\s*:\s*(-?\d+)/.exec(item)?.[1];
      return this.completedItem(this.base(timestamp, offset), {
        type: kind, id, status, exit_code: code === undefined ? undefined : Number(code),
      }, bytes);
    }
    if (!type || !call_id) return;
    if (type.endsWith("_output")) {
      // Decode only the wrapper at the start of the skipped output. Keep the
      // actual line for raw download, including when a poll closed an exec.
      const prefix = /"output"\s*:\s*"((?:[^"\\]|\\.){0,1024})/.exec(head)?.[1];
      const output = prefix ? decode('"' + prefix + '"') : "";
      // Older JSON-wrapped results put the metadata after the stdout string.
      const fields = head + tail;
      const code = /"exit_code"\s*:\s*(-?\d+)/.exec(fields)?.[1] ??
        (prefix?.startsWith('{\\"') ? /\\"exit_code\\"\s*:\s*(-?\d+)/.exec(fields)?.[1] : undefined);
      return this.finish(timestamp, { call_id, output, exit_code: code }, offset, bytes);
    }
    if (this.opts.replay && this.transcript.events.length) return;
    const name = /"name"\s*:\s*"([^"]+)"/.exec(head)?.[1];
    if (!name) return;
    this.toolIds.set(call_id, this.transcript.events.length);
    const call: ToolCallEvent = {
      ...this.base(timestamp, offset), kind: "tool_call", name, toolUseId: call_id, input: { note: omittedNote(bytes) },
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
    if (this.opts.replay && this.transcript.events.length &&
        p.type !== "item_completed" && p.type !== "function_call_output" && p.type !== "custom_tool_call_output" &&
        !(p.type === "function_call" && p.name === "write_stdin")) return;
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
      // The sidebar and replay use different caps. Compare the entire message
      // without retaining a potentially multi-megabyte string between polls.
      const digest = hash("sha256", text);
      if (prev?.kind === m.kind && prev.origin !== record.type && prev.digest === digest) return;
      this.previous = { kind: m.kind, origin: record.type, digest };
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
        this.finish(timestamp, { call_id: toolUseId, output: p.status === "failed" ? "Error: web search failed" : p.status }, offset);
        break;
      }
      case "function_call":
      case "custom_tool_call":
      case "local_shell_call":
        return this.start(base, p);
      case "function_call_output":
      case "custom_tool_call_output":
        return this.finish(timestamp, p, offset);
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
