import type { SessionEvent } from "@/lib/schema";
import { formatDuration, formatOffset, middleTruncate, shortPath, toolInputSummary } from "@/lib/format";
import { PromptText } from "./PromptText";
import { ToolName } from "./Names";
import { DiffView } from "./DiffView";
import { FullText } from "./FullText";
import { clipText, fullTextRef } from "@/lib/fulltext-ref";
import { ShowInGraph, SubagentBadge, TimelineFilter, type TimelineFilterKind } from "./TimelineFilter";
import type { IdleGap, LoopGroup, SessionInsights } from "@/lib/insights";
import { EndBadge } from "./SessionEnd";
import { subagentNames } from "@/lib/subagent-names";
import type { TestRun, TestWarning } from "@/lib/test-runs";
import { TestStatusPill, TestWarningRow } from "./TestRuns";

const IDLE_LABEL: Record<IdleGap["kind"], string> = {
  user: "waiting for the user",
  model: "no activity from the agent",
  tool: "tool running",
};

function IdleRow({ gap }: { gap: IdleGap }) {
  return (
    <li data-row data-idle className="relative py-1.5">
      <span className="absolute -left-[27px] top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-zinc-500 ring-4 ring-zinc-950" />
      <div
        className="flex items-center gap-2 rounded-md border border-dashed border-zinc-700 bg-zinc-900/40 px-2.5 py-1 text-xs text-zinc-300"
        title={`${gap.start} → ${gap.end}`}
      >
        <span aria-hidden>⏸</span>
        <span className="font-mono font-semibold text-zinc-100">{formatDuration(gap.durationMs)}</span>
        <span>idle · {IDLE_LABEL[gap.kind]}</span>
      </div>
    </li>
  );
}

const STYLE: Record<string, { label: string; dot: string; text: string }> = {
  session_start: { label: "Start", dot: "bg-zinc-500", text: "text-zinc-400" },
  user_prompt: { label: "Prompt", dot: "bg-sky-400", text: "text-sky-300" },
  assistant_message: { label: "Reply", dot: "bg-violet-400", text: "text-violet-300" },
  thinking: { label: "Thinking", dot: "bg-zinc-600", text: "text-zinc-400" },
  tool_call: { label: "Tool", dot: "bg-amber-400", text: "text-amber-300" },
  file_change: { label: "File", dot: "bg-emerald-400", text: "text-emerald-300" },
  subagent: { label: "Subagent", dot: "bg-pink-400", text: "text-pink-300" },
  system: { label: "System", dot: "bg-zinc-600", text: "text-zinc-400" },
};

interface RowMarks {
  loop?: { group: LoopGroup; index: number };
  test?: TestRun;
  slow?: IdleGap;
}

function Body({ e, cwd, sessionId, marks = {} }: { e: SessionEvent; cwd?: string; sessionId: string; marks?: RowMarks }) {
  switch (e.kind) {
    case "session_start":
      return <span className="font-mono text-xs text-zinc-400">{e.cwd && shortPath(e.cwd)} {e.gitBranch && `· ${e.gitBranch}`}</span>;
    case "user_prompt":
      return <PromptText e={e} sessionId={sessionId} limit={600} className="max-w-[110ch] whitespace-pre-wrap text-sm text-zinc-100" />;
    case "assistant_message":
      return <FullText {...clipText(e.text, 600)} limit={600} source={{ sessionId, event: fullTextRef(e, "text"), field: "text" }} as="markdown" className="max-w-[110ch] text-sm text-zinc-300" />;
    case "thinking":
      return (
        <details className="text-sm text-zinc-500">
          <summary className="cursor-pointer italic text-zinc-400">{e.text.slice(0, 120)}…</summary>
          <div className="mt-1">
            <FullText {...clipText(e.text, 6000)} limit={6000} source={{ sessionId, event: fullTextRef(e, "text"), field: "text" }} as="p" className="max-w-[110ch] whitespace-pre-wrap" />
          </div>
        </details>
      );
    case "tool_call":
      return (
        <details className="group text-sm">
          <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-2 sm:flex-nowrap">
            <ToolName raw={marks.test ? marks.test.runner : e.name} className="max-w-full shrink-0 truncate sm:max-w-[65%] font-mono font-semibold text-amber-200" />
            <span className="min-w-0 max-w-full truncate font-mono text-xs text-zinc-400">{shortPath(toolInputSummary(e.input), cwd).slice(0, 160)}</span>
            <span className="ml-auto shrink-0 font-mono text-xs text-zinc-400">
              {marks.loop && (
                <span
                  className="mr-2 rounded bg-orange-500/15 px-1.5 py-0.5 text-orange-300"
                  title={`Possible loop: call ${marks.loop.index + 1} of ${marks.loop.group.count} with the same input and no file change in between`}
                >
                  ↻ loop {marks.loop.index + 1}/{marks.loop.group.count}
                </span>
              )}
              {marks.slow && (
                <span className="mr-2 rounded bg-zinc-700/50 px-1.5 py-0.5 text-zinc-200" title="This call ran unusually long">
                  ⏸ long-running
                </span>
              )}
              {marks.test ? (
                <span className="mr-2">
                  <TestStatusPill run={marks.test} />
                </span>
              ) : (
                e.isError && <span className="mr-2 rounded bg-red-500/15 px-1.5 py-0.5 text-red-300">failed</span>
              )}
              {e.output === undefined ? "running…" : formatDuration(e.durationMs)}
            </span>
          </summary>
          <div className="mt-2 grid gap-2">
            <FullText
              {...clipText(JSON.stringify(e.input, null, 2) ?? "", 4000)}
              limit={4000}
              source={{ sessionId, event: fullTextRef(e, "input"), field: "input" }}
              as="pre" className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg p-3 font-mono text-xs bg-zinc-950 text-zinc-300"
            />
            {(e.output ?? e.partialOutput) !== undefined && (
              <FullText
                {...clipText((e.output ?? e.partialOutput) || "(no output)", 6000)}
                limit={6000}
                source={{ sessionId, event: fullTextRef(e, "output"), field: "output" }}
                as="pre"
                className={`max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg p-3 font-mono text-xs ${e.isError ? "bg-red-950/40 text-red-200" : "bg-zinc-950 text-zinc-400"}`}
              />
            )}
          </div>
        </details>
      );
    case "file_change": {
      const head = (
        <span className="font-mono text-sm text-emerald-200" title={e.path}>
          {e.operation} {middleTruncate(shortPath(e.path, cwd), 72)}{" "}
          {e.linesAdded !== undefined && (
            <>
              <span className="text-emerald-400">+{e.linesAdded}</span>{" "}
              <span className="text-red-400">−{e.linesRemoved}</span>
            </>
          )}
          {e.via === "shell" && (
            <span className="text-xs text-zinc-400" title={e.diffFrom === "git" ? "Changed by a shell command; diff captured with git by the plugin" : "Read from the shell command, so there is no diff"}>
              via shell
            </span>
          )}
        </span>
      );
      if (!e.diff) return head;
      return (
        <details>
          <summary className="cursor-pointer">{head}</summary>
          <div className="mt-2">
            <DiffView diff={e.diff} />
          </div>
        </details>
      );
    }
    case "subagent":
      return (
        <span className="text-sm text-pink-200">
          <span className="font-mono">{e.subagentType ?? "agent"}</span> · {e.description}
        </span>
      );
    case "system":
      if (e.subtype === "interrupted") {
        return <span className="text-xs font-medium text-rose-300">Interrupted by the user</span>;
      }
      return (
        <span className="text-xs text-zinc-400">
          {e.subtype}
          {e.durationMs !== undefined && ` · ${formatDuration(e.durationMs)}`}
          {e.text && ` · ${e.text.slice(0, 200)}`}
        </span>
      );
    default:
      return null;
  }
}

const FILTER_KIND: Partial<Record<SessionEvent["kind"], TimelineFilterKind>> = {
  user_prompt: "prompt",
  assistant_message: "agent",
  tool_call: "tool",
  file_change: "file",
};

/** Subagent prompts are the parent's task text, not something the user asked. */
const filterKind = (e: SessionEvent) => (e.kind === "user_prompt" && e.agentId ? undefined : FILTER_KIND[e.kind]);

export function Timeline({
  sessionId,
  events,
  cwd,
  eventNodes = {},
  insights,
}: {
  sessionId: string;
  events: SessionEvent[];
  cwd?: string;
  eventNodes?: Record<string, string>;
  insights?: SessionInsights;
}) {
  const loopOf = new Map<string, { group: LoopGroup; index: number }>();
  for (const group of insights?.loops ?? []) group.eventIds.forEach((id, index) => loopOf.set(id, { group, index }));
  const gapBefore = new Map<string, IdleGap>();
  const slow = new Map<string, IdleGap>();
  for (const g of insights?.gaps ?? []) (g.kind === "tool" ? slow : gapBefore).set(g.beforeEventId, g);
  const testOf = new Map<string, TestRun>();
  for (const r of insights?.tests.runs ?? []) testOf.set(r.eventId, r);
  const warningsAfter = new Map<string, TestWarning[]>();
  for (const w of insights?.tests.warnings ?? []) warningsAfter.set(w.eventId, [...(warningsAfter.get(w.eventId) ?? []), w]);
  const visible = events.filter((e) => e.kind !== "token_usage");
  const start = visible.length ? Date.parse(visible[0].timestamp) : 0;
  const counts: Record<TimelineFilterKind, number> = {
    all: visible.length,
    prompt: 0,
    agent: 0,
    tool: 0,
    file: 0,
    errors: 0,
    loops: loopOf.size,
    idle: insights?.gaps.length ?? 0,
    tests: testOf.size,
  };
  for (const e of visible) {
    const k = filterKind(e);
    if (k) counts[k]++;
    if (e.kind === "tool_call" && e.isError) counts.errors++;
  }
  // Token updates can be a child's first activity even though they have no row.
  const subagentName = subagentNames(events);
  let turn = 0;
  return (
    <TimelineFilter counts={counts}>
      <ol className="relative border-l border-zinc-800 pl-6">
        {visible.map((e) => {
          const st = STYLE[e.kind];
          const header = e.kind === "user_prompt" && !e.agentId ? ++turn : undefined;
          const marks: RowMarks = { loop: loopOf.get(e.id), slow: slow.get(e.id), test: testOf.get(e.id) };
          const test = marks.test;
          const gap = gapBefore.get(e.id);
          const sub = e.agentId ? subagentName.get(e.agentId) : undefined;
          return [
            gap && <IdleRow key={`idle-${e.id}`} gap={gap} />,
            header !== undefined && (
              <li key={`turn-${header}`} data-turn-header className="-ml-6 pb-1 pt-4 first:pt-0">
                <span className="rounded bg-zinc-900 px-2 py-0.5 text-xs font-semibold text-zinc-300">Turn {header}</span>
              </li>
            ),
            <li
              key={`${e.kind}:${e.id}`}
              id={`ev-${e.id}`}
              data-row
              data-kind={filterKind(e) ?? "other"}
              data-error={e.kind === "tool_call" && e.isError ? "" : undefined}
              data-loop={marks.loop ? "" : undefined}
              data-idle={marks.slow ? "" : undefined}
              data-test={test ? "" : undefined}
              className="group/row relative scroll-mt-16 py-2 transition-colors"
            >
              <span
                className={`absolute -left-[29px] top-3.5 h-2.5 w-2.5 rounded-full ring-4 ring-zinc-950 ${
                  test ? (test.status === "pass" ? "bg-emerald-400" : test.status === "fail" ? "bg-red-500" : "bg-zinc-400") : st.dot
                }`}
              />
              <div className="flex items-baseline gap-3">
                <span className="w-16 shrink-0 font-mono text-[11px] text-zinc-400">
                  {formatOffset(Date.parse(e.timestamp) - start)}
                </span>
                <span
                  className={`w-16 shrink-0 text-[11px] font-semibold uppercase tracking-wide ${
                    test ? (test.status === "fail" ? "text-red-300" : test.status === "pass" ? "text-emerald-300" : "text-zinc-300") : st.text
                  }`}
                >
                  {test ? "Test" : st.label}
                </span>
                <div className="min-w-0 flex-1">
                  {e.origin === "hook" && (
                    <span className="mr-2 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                      hook
                    </span>
                  )}
                  {e.agentId && (
                    <SubagentBadge
                      agentId={e.agentId}
                      name={sub?.name ?? "subagent"}
                      startEventId={sub && eventNodes[sub.startEventId] ? sub.startEventId : undefined}
                    />
                  )}
                  <Body e={e} cwd={cwd} sessionId={sessionId} marks={marks} />
                </div>
                {eventNodes[e.id] && <ShowInGraph eventId={e.id} />}
              </div>
            </li>,
            ...(warningsAfter.get(e.id) ?? []).map((w) => <TestWarningRow key={`tw-${w.kind}-${e.id}`} warning={w} />),
          ];
        })}
        {insights && insights.end.status !== "unknown" && (
          <li data-row data-kind="end" className="relative pt-4">
            <span className="absolute -left-[29px] top-[22px] h-2.5 w-2.5 rounded-full bg-zinc-300 ring-4 ring-zinc-950" />
            <div className="flex items-baseline gap-3 text-sm">
              <span className="w-16 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">End</span>
              <EndBadge end={insights.end} />
              {insights.end.detail && <span className="text-xs text-zinc-400">{insights.end.detail}</span>}
            </div>
          </li>
        )}
      </ol>
    </TimelineFilter>
  );
}
