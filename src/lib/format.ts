import type { AgentSource, TokenUsage } from "./schema";

/** Display name of the agent that wrote a session. */
export const agentLabel = (source: AgentSource) => (source === "opencode" ? "OpenCode" : "Claude Code");

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

export const totalTokens = (u: TokenUsage) => u.input + u.output + u.cacheRead + u.cacheCreation;

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** "mm:ss" / "h:mm:ss". */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** "+mm:ss" / "+h:mm:ss" offset from session start. */
export const formatOffset = (ms: number) => `+${formatClock(ms)}`;

/**
 * Short, readable path: relative to the session's cwd when inside it,
 * otherwise with the home directory replaced by "~".
 */
export function shortPath(path: string, cwd?: string): string {
  if (cwd && path.startsWith(cwd + "/")) return path.slice(cwd.length + 1);
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~").replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~");
}

/** "…/dir/file.ts" for long paths; full path belongs in a title attribute. */
export function middleTruncate(path: string, max = 48): string {
  if (path.length <= max) return path;
  const parts = path.split("/");
  let out = parts.at(-1) ?? path;
  for (let i = parts.length - 2; i >= 0; i--) {
    const next = `${parts[i]}/${out}`;
    if (next.length + 2 > max) break;
    out = next;
  }
  return `…/${out}`;
}

export function formatDate(iso?: string): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function projectName(cwd?: string): string {
  if (!cwd) return "unknown";
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;
}

/** One-line description of a tool call's input. */
export function toolInputSummary(input: unknown): string {
  if (input == null || typeof input !== "object") return String(input ?? "");
  const i = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "notebook_path", "pattern", "description", "query", "url", "skill", "prompt"]) {
    if (typeof i[key] === "string") return i[key] as string;
  }
  return JSON.stringify(input);
}

export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} chars truncated)` : s;
}

/** Failed tool calls across all tools of a session. */
export const toolErrorCount = (toolUsage: Record<string, { errors: number }>) =>
  Object.values(toolUsage).reduce((a, t) => a + t.errors, 0);

/** Tokens the model actually processed fresh (cache reads excluded). */
export const freshTokens = (u: TokenUsage) => u.input + u.output + u.cacheCreation;
