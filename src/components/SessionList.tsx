import Link from "next/link";
import { LiveBadge } from "./LiveUpdates";
import { LinkPending } from "./LinkPending";
import type { SessionListItem } from "@/lib/claude/store";
import { sessionHref } from "@/lib/projects";
import { agentLabel, formatDate, formatDuration, formatTokens, projectName, toolErrorCount, totalTokens } from "@/lib/format";

export function SessionList({
  sessions,
  selectedId,
  project,
  environment,
  showAgent = false,
}: {
  sessions: SessionListItem[];
  selectedId?: string;
  project?: string;
  environment?: string;
  /** Label each session with its agent (when more than one agent shows up). */
  showAgent?: boolean;
}) {
  const showOrigin = sessions.some((s) => s.sandbox);
  return (
    <nav className="flex flex-col gap-1 p-2" aria-label="Sessions">
      {sessions.map((s) => {
        const active = s.id === selectedId;
        const errors = toolErrorCount(s.toolUsage);
        const tokens = formatTokens(totalTokens(s.tokens));
        const duration = formatDuration(s.activeDurationMs ?? s.durationMs);
        return (
          <Link
            key={s.id}
            href={sessionHref(s.id, project, environment)}
            aria-current={active ? "page" : undefined}
            className={`group rounded-lg border px-3 py-2.5 transition-colors ${
              active
                ? "border-violet-500/50 bg-violet-500/10"
                : "border-transparent hover:border-zinc-800 hover:bg-zinc-900"
            }`}
          >
            {showOrigin && (
              <div className="mb-1 truncate text-xs text-zinc-400">
                {s.sandbox ? <span className="text-sky-300">Sandbox · {s.sandbox}</span> : "Host"}
              </div>
            )}
            <div className="flex items-start gap-2">
              <div className="line-clamp-2 flex-1 text-sm font-medium text-zinc-100">{s.title}</div>
              {s.live && <LiveBadge />}
              <LinkPending />
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs text-zinc-400">
              <span className="truncate rounded bg-zinc-800/80 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                {projectName(s.cwd)}
              </span>
              {showAgent && (
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    s.source === "codex" ? "bg-sky-500/15 text-sky-300"
                    : s.source === "opencode" ? "bg-teal-500/15 text-teal-300"
                    : "bg-orange-500/15 text-orange-300"
                  }`}
                >
                  {agentLabel(s.source)}
                </span>
              )}
              <span className="shrink-0">{formatDate(s.startedAt)}</span>
            </div>
            <div className="mt-1.5 flex gap-3 font-mono text-[11px] text-zinc-400">
              <span aria-label={`${tokens} tokens`} title="Tokens (incl. cache)">◆ {tokens}</span>
              <span aria-label={`${s.toolCallCount} tool calls`} title="Tool calls">⚙ {s.toolCallCount}</span>
              <span aria-label={`Active for ${duration}`} title={`Active time (${formatDuration(s.durationMs)} from session start to last event)`}>◷ {duration}</span>
              {errors > 0 && (
                <span className="text-red-400" aria-label={`${errors} failed tool calls`} title="Failed tool calls">
                  ✕ {errors}
                </span>
              )}
            </div>
          </Link>
        );
      })}
      {sessions.length === 0 && project && (
        <div className="space-y-2 p-4 text-sm text-zinc-400">
          <p className="font-medium text-zinc-200">No sessions in this project.</p>
          <p>
            Pick another project above, or{" "}
            <Link href="/?project=all" className="text-violet-300 underline underline-offset-4">
              show all projects
            </Link>
            .
          </p>
        </div>
      )}
      {sessions.length === 0 && !project && (
        <div className="space-y-2 p-4 text-sm text-zinc-400">
          <p className="font-medium text-zinc-200">No sessions yet.</p>
          <p>
            Run Claude Code, Codex or OpenCode in any project. Sessions from{" "}
            <code className="font-mono text-xs">~/.claude/projects</code>,{" "}
            <code className="font-mono text-xs">~/.codex/sessions</code> and{" "}
            <code className="font-mono text-xs">~/.local/share/opencode</code> show up here automatically.
          </p>
          <p>For Claude Code, install the plugin to stream tool calls live while the agent works.</p>
        </div>
      )}
    </nav>
  );
}
