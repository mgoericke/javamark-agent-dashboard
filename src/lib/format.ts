import type { AgentSource, TokenUsage } from "./schema";
import { shellCommand } from "./shell-files";

/** Display name of the agent that wrote a session. */
const AGENT_LABELS: Record<AgentSource, string> = {
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  codex: "Codex",
};
export const agentLabel = (source: AgentSource) => AGENT_LABELS[source];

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

/**
 * Readable tool name. MCP tools are logged as `mcp__<server>__<tool>`; the tool is what
 * matters, so it comes first. Connector ids (UUIDs) are cut to their first block.
 */
export function toolName(raw: string): { name: string; server?: string } {
  const m = raw.match(/^mcp__(.+?)__(.+)$/);
  if (!m) return { name: raw };
  return { name: m[2], server: m[1].replace(/^([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f-]+$/i, "$1") };
}

/**
 * Changed files by directory. Files in the session's folder are relative to it; files
 * elsewhere share a `root` heading (their common parent) instead of repeating it.
 */
export function groupFiles(files: string[], cwd?: string) {
  const inside = files.filter((f) => !cwd || f.startsWith(cwd + "/"));
  const outside = files.filter((f) => !inside.includes(f));
  const section = (paths: { full: string; rel: string }[], root?: string) => {
    const dirs = new Map<string, { name: string; full: string }[]>();
    for (const { full, rel } of paths) {
      const i = rel.lastIndexOf("/");
      const dir = i > 0 ? rel.slice(0, i) : ".";
      dirs.set(dir, [...(dirs.get(dir) ?? []), { name: rel.slice(i + 1), full }]);
    }
    return { root, dirs: [...dirs.entries()].sort(([a], [b]) => a.localeCompare(b)) };
  };
  const out = [];
  if (inside.length) out.push(section(inside.map((full) => ({ full, rel: shortPath(full, cwd) }))));
  // One section per project-like folder: `~/a/b/project`, or the first three levels elsewhere.
  const rels = outside.map((full) => ({ full, rel: shortPath(full) }));
  const common = (list: string[]) => {
    const split = list.map((r) => r.split("/").slice(0, -1));
    let n = 0;
    while (split[0][n] !== undefined && split.every((p) => p[n] === split[0][n])) n++;
    return split[0].slice(0, n);
  };
  const byTop = new Map<string, typeof rels>();
  for (const r of rels) {
    const key = r.rel.split("/").slice(0, -1).slice(0, 4).join("/");
    byTop.set(key, [...(byTop.get(key) ?? []), r]);
  }
  for (const [, list] of [...byTop.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const root = common(list.map((r) => r.rel)).join("/");
    out.push(section(list.map((r) => ({ full: r.full, rel: r.rel.slice(root.length + 1) })), root || "/"));
  }
  return out;
}

export function formatDate(iso?: string): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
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
  const command = shellCommand(i);
  if (command !== undefined) return command;
  for (const key of ["file_path", "filePath", "notebook_path", "pattern", "path", "description", "query", "url", "skill", "prompt", "text"]) {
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
