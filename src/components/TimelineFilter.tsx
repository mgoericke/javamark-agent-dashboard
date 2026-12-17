"use client";

import { useEffect, useState } from "react";

export type TimelineFilterKind = "all" | "prompt" | "agent" | "tool" | "file" | "errors" | "loops" | "idle" | "tests";

const CHIPS: { key: TimelineFilterKind; label: string; dot?: string }[] = [
  { key: "all", label: "All" },
  { key: "prompt", label: "Prompts", dot: "bg-sky-400" },
  { key: "agent", label: "Replies", dot: "bg-violet-400" },
  { key: "tool", label: "Tool calls", dot: "bg-amber-400" },
  { key: "file", label: "File changes", dot: "bg-emerald-400" },
  { key: "errors", label: "Failed", dot: "bg-red-400" },
  { key: "loops", label: "Possible loops", dot: "bg-orange-400" },
  { key: "idle", label: "Idle", dot: "bg-zinc-400" },
  { key: "tests", label: "Test runs", dot: "bg-emerald-400" },
];

/** URL hashes that preselect a filter (links from the Agent Ledger). */
const HASH_FILTER: Record<string, TimelineFilterKind> = {
  "#timeline-errors": "errors",
  "#timeline-loops": "loops",
  "#timeline-idle": "idle",
  "#timeline-tests": "tests",
};

/**
 * Filter chips for the server-rendered timeline. Rows carry data-kind / data-error;
 * the filter only toggles a data attribute, CSS does the hiding (see globals.css).
 * "#timeline-errors", "#timeline-loops", "#timeline-idle" and "#timeline-tests" in the URL select a filter.
 */
export function TimelineFilter({ counts, children }: { counts: Record<TimelineFilterKind, number>; children: React.ReactNode }) {
  const [filter, setFilter] = useState<TimelineFilterKind>("all");

  useEffect(() => {
    const fromHash = () => {
      const preset = HASH_FILTER[window.location.hash];
      if (preset) {
        setFilter(preset);
        document.getElementById("timeline")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  return (
    <div id="timeline" className="scroll-mt-4">
      <span id="timeline-loops" />
      <span id="timeline-idle" />
      <span id="timeline-tests" />
      <div id="timeline-errors" className="sticky top-0 z-10 -mx-2 mb-3 flex flex-wrap items-center gap-1.5 bg-zinc-950/90 px-2 py-2 backdrop-blur">
        <h3 className="mr-2 text-sm font-semibold text-zinc-200">Agent Timeline</h3>
        {CHIPS.filter((c) => c.key === "all" || counts[c.key] > 0).map((c) => (
          <button
            key={c.key}
            onClick={() => {
              setFilter(c.key);
              if (window.location.hash) history.replaceState(null, "", window.location.pathname + window.location.search);
            }}
            aria-pressed={filter === c.key}
            className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition-colors ${
              filter === c.key ? "bg-zinc-100 text-zinc-900" : "bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            {c.dot && <span className={`h-1.5 w-1.5 rounded-full ${c.dot}`} />}
            {c.label}
            <span className={`font-mono ${filter === c.key ? "text-zinc-600" : "text-zinc-400"}`}>{counts[c.key]}</span>
          </button>
        ))}
      </div>
      <div data-timeline-filter={filter}>{children}</div>
    </div>
  );
}

/** Row action: select the matching node in the flow graph. */
export const showInGraph = (eventId: string) => window.dispatchEvent(new CustomEvent("show-in-graph", { detail: eventId }));

/** Small pink badge on rows inside a subagent; opens that subagent in the flow graph. */
export function SubagentBadge({ name, agentId, startEventId }: { name: string; agentId: string; startEventId?: string }) {
  const cls = "mr-2 rounded bg-pink-500/15 px-1.5 py-0.5 font-mono text-[10px] text-pink-300";
  if (!startEventId) return <span className={cls} title={`Inside subagent ${agentId}`}>↳ {name}</span>;
  return (
    <button
      onClick={() => showInGraph(startEventId)}
      className={`${cls} cursor-pointer hover:bg-pink-500/25 hover:text-pink-200`}
      title={`Inside subagent ${agentId}: show it in the flow graph`}
    >
      ↳ {name}
    </button>
  );
}

export function ShowInGraph({ eventId }: { eventId: string }) {
  return (
    <button
      onClick={() => showInGraph(eventId)}
      className="shrink-0 rounded px-1.5 text-[11px] text-zinc-400 opacity-0 transition-opacity hover:text-violet-300 focus:opacity-100 group-hover/row:opacity-100"
      title="Show this step in the flow graph"
    >
      graph ↑
    </button>
  );
}
