/**
 * Shared event schema for agent sessions.
 *
 * Every source (Claude Code transcripts and hooks, Codex, OpenCode)
 * is translated into these types, so the UI only ever deals with one shape.
 */

export type AgentSource = "claude-code" | "opencode" | "codex";

export interface TokenUsage {
  /** Uncached input tokens. */
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  /** Part of `output` spent on thinking, when the source reports it. */
  thinking: number;
}

export const emptyUsage = (): TokenUsage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheCreation: 0,
  thinking: 0,
});

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheCreation: a.cacheCreation + b.cacheCreation,
    thinking: a.thinking + b.thinking,
  };
}

interface BaseEvent {
  /** Stable id, unique within the session. */
  id: string;
  sessionId: string;
  /** ISO-8601 timestamp. */
  timestamp: string;
  source: AgentSource;
  /** Set for events produced inside a subagent; undefined for the main agent. */
  agentId?: string;
  /** For nested threads, the subagent that spawned this agent, when recorded. */
  parentAgentId?: string;
  /** Where the event came from: the transcript file or a live hook (default: transcript). */
  origin?: "transcript" | "hook";
  /** Some text of this event was shortened to stay within the memory limits. */
  truncated?: boolean;
}

export interface SessionStartEvent extends BaseEvent {
  kind: "session_start";
  cwd?: string;
  gitBranch?: string;
  agentVersion?: string;
}

export interface UserPromptEvent extends BaseEvent {
  kind: "user_prompt";
  text: string;
}

export interface AssistantMessageEvent extends BaseEvent {
  kind: "assistant_message";
  text: string;
  model?: string;
}

export interface ThinkingEvent extends BaseEvent {
  kind: "thinking";
  text: string;
}

export interface TestOutcome {
  status?: "pass" | "fail";
  passed?: number;
  failed?: number;
}

export interface ToolCallEvent extends BaseEvent {
  kind: "tool_call";
  toolUseId: string;
  name: string;
  input: unknown;
  /** Text output of the tool; undefined while the call is still running. */
  output?: string;
  /** What a command printed so far when it returned to the agent but its process kept running (e.g. a dev server). */
  partialOutput?: string;
  /** Runner verdict from the complete output when the preview was shortened. */
  testOutcome?: TestOutcome;
  isError?: boolean;
  /** Time between the tool request and its result. */
  durationMs?: number;
  completedAt?: string;
  /** Size of a result line that was too large to load (see AGENT_DASHBOARD_MAX_LINE_MB). */
  omittedBytes?: number;
  /** Which side of the call that line held. */
  omittedField?: "input" | "output";
}

export type FileOperation = "create" | "edit" | "write" | "delete";

export interface FileChangeEvent extends BaseEvent {
  kind: "file_change";
  toolUseId: string;
  path: string;
  operation: FileOperation;
  linesAdded?: number;
  linesRemoved?: number;
  /** Unified diff (hunks only, may be truncated). */
  diff?: string;
  /** Changed by a shell command (`mv`, `sed -i`, redirects, …), not by a file tool. */
  via?: "shell";
  /**
   * "git": captured by the plugin's hook from `git status`/`git diff` around the shell
   * call, with a real diff. Without it a shell change is read from the command text
   * (a heuristic, without a diff).
   */
  diffFrom?: "git";
}

export interface SubagentEvent extends BaseEvent {
  kind: "subagent";
  toolUseId: string;
  /** Child session id when the spawning tool returns it. */
  childId?: string;
  subagentType?: string;
  description?: string;
  prompt?: string;
}

export interface TokenUsageEvent extends BaseEvent {
  kind: "token_usage";
  /** API message id the usage belongs to. */
  messageId: string;
  model?: string;
  usage: TokenUsage;
}

export interface SystemEvent extends BaseEvent {
  kind: "system";
  subtype: string;
  text?: string;
  durationMs?: number;
}

export type SessionEvent =
  | SessionStartEvent
  | UserPromptEvent
  | AssistantMessageEvent
  | ThinkingEvent
  | ToolCallEvent
  | FileChangeEvent
  | SubagentEvent
  | TokenUsageEvent
  | SystemEvent;

export type SessionEventKind = SessionEvent["kind"];

export interface ToolStats {
  count: number;
  errors: number;
  /** Sum of durations of calls with a known duration. */
  totalDurationMs: number;
}

export interface SessionSummary {
  sandbox?: string;
  id: string;
  source: AgentSource;
  title: string;
  cwd?: string;
  gitBranch?: string;
  agentVersion?: string;
  startedAt?: string;
  endedAt?: string;
  /** Wall-clock time from session start to last event (excluding inherited Codex history). */
  durationMs?: number;
  /** Time the agent worked: the duration without idle gaps, or its own per-turn durations if higher. */
  activeDurationMs?: number;
  models: string[];
  tokens: TokenUsage;
  tokensByModel: Record<string, TokenUsage>;
  /** Cost as reported by the agent itself, if any. */
  costUsd?: number;
  toolUsage: Record<string, ToolStats>;
  toolCallCount: number;
  userPromptCount: number;
  assistantMessageCount: number;
  subagentCount: number;
  filesChanged: string[];
  /** Events whose text was shortened, and transcript lines skipped as too large. */
  truncatedEvents?: number;
  omittedLines?: number;
  /** Values hidden by secret masking (see src/lib/secrets.ts). */
  maskedSecrets?: number;
}

export interface SessionActivity {
  /** Last time the transcript changed or a live event arrived. */
  lastActivityAt?: string;
  /** True while the session shows activity within the live window. */
  live: boolean;
}

export interface ParsedSession {
  summary: SessionSummary;
  /** Chronological. */
  events: SessionEvent[];
}
