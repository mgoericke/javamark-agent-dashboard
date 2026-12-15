/**
 * Translates Claude Code hook payloads (what a hook command receives on stdin)
 * into the shared event schema.
 * See https://code.claude.com/docs/en/hooks for the payload fields.
 */
import { limits } from "../limits";
import type { FileChangeEvent, FileOperation, SessionEvent } from "../schema";

export interface HookPayload {
  hook_event_name?: string;
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_response?: unknown;
  tool_use_id?: string;
  message?: string;
  source?: string;
  agent_id?: string;
  agent_type?: string;
  /** Added by the plugin's hook after a Bash call: files the command changed, from git. */
  agent_dashboard_shell_changes?: unknown;
  [key: string]: unknown;
}

const MAX_OUTPUT = 20_000;

function stringify(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? "";
  return s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n… (truncated)` : s;
}

/** Tool inputs can be huge too (the content of a Write); keep each string short. */
function capInput(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.length > MAX_OUTPUT ? `${v.slice(0, MAX_OUTPUT)}\n… (truncated)` : v;
  if (depth > 6 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.slice(0, 500).map((x) => capInput(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, capInput(x, depth + 1)]));
}

export function hookPayloadToEvent(
  p: HookPayload,
  receivedAt: string,
  seq: number | string,
): SessionEvent | undefined {
  const sessionId = p.session_id;
  const kind = p.hook_event_name;
  if (!sessionId || !kind) return undefined;
  const base = {
    sessionId,
    timestamp: receivedAt,
    source: "claude-code" as const,
    agentId: p.agent_id,
    origin: "hook" as const,
  };
  const fallbackId = `live:${seq}`;

  switch (kind) {
    case "SessionStart":
      return { ...base, id: fallbackId, kind: "session_start", cwd: p.cwd };
    case "UserPromptSubmit":
      return { ...base, id: fallbackId, kind: "user_prompt", text: p.prompt ?? "" };
    case "PreToolUse":
    case "PostToolUse":
    case "PostToolUseFailure": {
      const toolUseId = p.tool_use_id ?? fallbackId;
      const done = kind !== "PreToolUse";
      return {
        ...base,
        id: toolUseId,
        kind: "tool_call",
        toolUseId,
        name: p.tool_name ?? "unknown",
        input: capInput(p.tool_input),
        ...(done
          ? {
              output: stringify(p.tool_response ?? p.error ?? ""),
              ...(stringify(p.tool_response ?? p.error ?? "").endsWith("… (truncated)") ? { truncated: true } : {}),
              isError: kind === "PostToolUseFailure",
              completedAt: receivedAt,
            }
          : {}),
      };
    }
    default:
      return {
        ...base,
        id: fallbackId,
        kind: "system",
        subtype: `hook:${kind}`,
        text: p.message ?? p.agent_type ?? p.source,
      };
  }
}

const OPERATIONS = new Set<FileOperation>(["create", "edit", "write", "delete"]);
const MAX_SHELL_CHANGES = 50;
const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);

/**
 * File changes that the plugin's hook captured with git around a shell call
 * (`agent_dashboard_shell_changes` on a PostToolUse payload). Malformed entries are dropped.
 */
export function shellChangeEvents(p: HookPayload, receivedAt: string): FileChangeEvent[] {
  const list = p.agent_dashboard_shell_changes;
  const toolUseId = p.tool_use_id;
  if (!Array.isArray(list) || !p.session_id || !toolUseId) return [];
  if (p.hook_event_name !== "PostToolUse" && p.hook_event_name !== "PostToolUseFailure") return [];
  const max = limits().maxTextChars;
  const out: FileChangeEvent[] = [];
  for (const raw of list.slice(0, MAX_SHELL_CHANGES)) {
    const c = raw as { path?: unknown; operation?: unknown; diff?: unknown; linesAdded?: unknown; linesRemoved?: unknown; truncated?: unknown };
    if (typeof c?.path !== "string" || !c.path.startsWith("/") || !OPERATIONS.has(c.operation as FileOperation)) continue;
    const ev: FileChangeEvent = {
      id: `${toolUseId}:git:${out.length}`,
      sessionId: p.session_id,
      timestamp: receivedAt,
      source: "claude-code",
      agentId: p.agent_id,
      origin: "hook",
      kind: "file_change",
      toolUseId,
      path: c.path,
      operation: c.operation as FileOperation,
      via: "shell",
      diffFrom: "git",
      linesAdded: count(c.linesAdded),
      linesRemoved: count(c.linesRemoved),
    };
    if (typeof c.diff === "string") {
      ev.diff = c.diff.length > max ? `${c.diff.slice(0, max)}\n… (truncated)` : c.diff;
      if (c.truncated === true || c.diff.length > max) ev.truncated = true;
    }
    out.push(ev);
  }
  return out;
}

/**
 * Where the hook captured a shell call's changes with git, those win over the changes
 * guessed from the command text for the same call and path. Guesses git cannot see
 * (ignored files, paths outside the repository) stay.
 */
export function preferGitShellChanges<T extends SessionEvent>(events: T[]): T[] {
  const captured = new Set<string>();
  for (const e of events) if (e.kind === "file_change" && e.diffFrom === "git") captured.add(`${e.toolUseId}\0${e.path}`);
  if (!captured.size) return events;
  return events.filter(
    (e) => !(e.kind === "file_change" && e.via === "shell" && e.diffFrom !== "git" && captured.has(`${e.toolUseId}\0${e.path}`)),
  );
}
