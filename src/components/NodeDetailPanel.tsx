"use client";

import { useEffect, useRef, useState } from "react";
import type { NodeDetails, DetailEvent } from "@/lib/node-details";
import { formatDuration, formatTokens, shortPath, toolInputSummary } from "@/lib/format";
import { PromptText } from "./PromptText";
import { ToolName } from "./Names";
import { FullText } from "./FullText";
import { Splitter, useStoredNumber } from "./Splitter";

const INSPECTOR = { default: 440, min: 320, max: 960 };
import { fullTextRef } from "@/lib/fulltext-ref";
import { classifyTestRun } from "@/lib/test-runs";
import { TestStatusPill } from "./TestRuns";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: NodeDetails };

export const KIND_TITLE = { prompt: "Prompt", agent: "Agent", tool: "Tool", subagent: "Subagent", file: "File", turn: "Turn" } as const;

// Static class names: Tailwind cannot see dynamically built ones.
const TONE = {
  zinc: "text-zinc-400",
  sky: "text-sky-400",
  violet: "text-violet-400",
  pink: "text-pink-400",
  emerald: "text-emerald-400",
} as const;

function Block({ label, children, tone = "zinc" }: { label?: string; children: React.ReactNode; tone?: keyof typeof TONE }) {
  return (
    <div className="space-y-1">
      {label && <div className={`text-[11px] font-semibold uppercase tracking-wide ${TONE[tone]}`}>{label}</div>}
      {children}
    </div>
  );
}

const Pre = ({ children, error }: { children: React.ReactNode; error?: boolean }) => (
  <pre
    className={`max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg p-2.5 font-mono text-[11px] ${
      error ? "bg-red-950/40 text-red-200" : "bg-black/40 text-zinc-300"
    }`}
  >
    {children}
  </pre>
);

const preClass = (error?: boolean) =>
  `max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg p-2.5 font-mono text-[11px] ${
    error ? "bg-red-950/40 text-red-200" : "bg-black/40 text-zinc-300"
  }`;

function EventItem({
  e,
  onJump,
  single,
  cwd,
  sessionId,
}: {
  e: DetailEvent;
  onJump: (id: string) => void;
  single: boolean;
  cwd?: string;
  sessionId: string;
}) {
  const jump = (
    <button onClick={() => onJump(e.id)} className="text-[11px] text-zinc-400 hover:text-violet-300">
      in timeline ↓
    </button>
  );
  switch (e.kind) {
    case "user_prompt":
      return (
        <Block label={single ? undefined : "Prompt"} tone="sky">
          <PromptText e={e} sessionId={sessionId} limit={12_000} className="whitespace-pre-wrap break-words text-sm text-zinc-100" />
          {jump}
        </Block>
      );
    case "assistant_message":
      return (
        <Block label="Reply" tone="violet">
          <FullText
            text={e.text}
            limit={12_000}
            source={{ sessionId, event: fullTextRef(e, "text"), field: "text" }}
            as="markdown"
            className="max-w-[110ch] text-sm text-zinc-200"
          />
          {jump}
        </Block>
      );
    case "thinking":
      return (
        <details className="text-sm text-zinc-400">
          <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide">Thinking</summary>
          <div className="mt-1">
            <FullText
              text={e.text}
              limit={12_000}
              source={{ sessionId, event: fullTextRef(e, "text"), field: "text" }}
              className="max-w-[110ch] whitespace-pre-wrap italic"
            />
          </div>
        </details>
      );
    case "tool_call": {
      const test = classifyTestRun(e);
      return (
        <details className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2.5" open={single}>
          <summary className="flex cursor-pointer items-baseline gap-2 text-xs">
            <ToolName raw={e.name} className="max-w-[65%] shrink-0 truncate font-mono font-semibold text-amber-200" />
            <span className="min-w-0 flex-1 truncate font-mono text-zinc-400">{shortPath(toolInputSummary(e.input), cwd)}</span>
            <span className="shrink-0 font-mono text-zinc-400">
              {test ? (
                <span className="mr-1">
                  <TestStatusPill run={test} withCounts={false} />
                </span>
              ) : (
                e.isError && <span className="mr-1 rounded bg-red-500/15 px-1 text-red-300">failed</span>
              )}
              {e.output === undefined ? "running…" : formatDuration(e.durationMs)}
            </span>
          </summary>
          <div className="mt-2 space-y-2">
            <Block label="Input">
              <FullText
                text={JSON.stringify(e.input, null, 2) ?? ""}
                limit={12_000}
                source={{ sessionId, event: fullTextRef(e, "input"), field: "input" }}
                as="pre" className={preClass()}
              />
            </Block>
            {(e.output ?? e.partialOutput) !== undefined && (
              <Block label="Output">
                <FullText
                  text={(e.output ?? e.partialOutput) || "(no output)"}
                  limit={12_000}
                  source={{ sessionId, event: fullTextRef(e, "output"), field: "output" }}
                  as="pre" className={preClass(e.isError)}
                />
              </Block>
            )}
            {jump}
          </div>
        </details>
      );
    }
    case "subagent":
      return (
        <Block label={`Task · ${e.subagentType ?? "subagent"}`} tone="pink">
          {e.description && <p className="text-sm text-pink-100">{e.description}</p>}
          {e.prompt && <FullText text={e.prompt} limit={12_000} source={{ sessionId, event: fullTextRef(e, "prompt"), field: "prompt" }} as="pre" className={preClass()} />}
        </Block>
      );
    case "file_change":
      return (
        <Block label={
            e.via === "shell" && e.linesAdded === undefined
              ? `${e.operation} · via shell`
              : `${e.operation} · +${e.linesAdded ?? 0} −${e.linesRemoved ?? 0}${e.via === "shell" ? " · via shell" : ""}`
          } tone="emerald">
          {e.diffHtml ? (
            <div
              className="max-h-[28rem] overflow-auto rounded-lg border border-zinc-800 text-[11px] [&_pre]:!bg-black/40 [&_pre]:p-2.5"
              dangerouslySetInnerHTML={{ __html: e.diffHtml }}
            />
          ) : (
            <p className="text-xs text-zinc-400">{e.via === "shell" && e.diffFrom !== "git"
                ? "Changed by a shell command, which leaves no diff in the log. The Claude Code plugin captures one with git."
                : "No diff available."}</p>
          )}
          {jump}
        </Block>
      );
    default:
      return null;
  }
}

export function NodeDetailPanel({
  sessionId,
  nodeId,
  onClose,
  onJump,
}: {
  sessionId: string;
  nodeId: string;
  onClose: () => void;
  onJump: (eventId: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [width, setWidth] = useStoredNumber("agent-dashboard.inspector", INSPECTOR.default, INSPECTOR.min, INSPECTOR.max);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), [nodeId]);
  const [state, setState] = useState<State>({ status: "loading" });
  const [prevKey, setPrevKey] = useState(`${sessionId}/${nodeId}`);
  if (prevKey !== `${sessionId}/${nodeId}`) {
    setPrevKey(`${sessionId}/${nodeId}`);
    setState({ status: "loading" });
  }

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/sessions/${sessionId}/nodes/${encodeURIComponent(nodeId)}`, { signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
        return r.json() as Promise<NodeDetails>;
      })
      .then((data) => setState({ status: "ok", data }))
      .catch((err: Error) => {
        if (err.name !== "AbortError") setState({ status: "error", message: err.message });
      });
    return () => ctrl.abort();
  }, [sessionId, nodeId, attempt]);

  const data = state.status === "ok" ? state.data : undefined;
  const calls = data?.events.filter((e) => e.kind === "tool_call") ?? [];
  // Subagents: the Task call's output is the subagent's result.
  const isSub = data?.node.kind === "subagent";

  return (
    <aside
      role="complementary"
      aria-labelledby="node-detail-title"
      aria-label="Agent Inspector"
      style={{ width: `min(${width}px, 92%)` }}
      className="absolute inset-y-0 right-0 z-20 flex flex-col border-l border-zinc-800 bg-zinc-950/95 shadow-2xl backdrop-blur">
      <Splitter
        label="Width of the Agent Inspector"
        value={width}
        min={INSPECTOR.min}
        max={INSPECTOR.max}
        step={24}
        valueText={`${Math.round(width)} px`}
        invert
        onChange={(v) => setWidth(v)}
        onReset={() => setWidth(null)}
        toValue={(start, dx) => start + dx}
        className="absolute inset-y-0 -left-1.5 z-30 w-3 cursor-col-resize"
      />
      <header className="flex items-start gap-2 border-b border-zinc-800 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
            <span className="text-zinc-400">Agent Inspector · </span>
            {data ? KIND_TITLE[data.node.kind] : "…"}
            {data && data.node.hits.length > 1 && ` · ${data.node.hits.length}×`}
            {data && data.node.errors > 0 && <span className="text-red-300"> · {data.node.errors} failed</span>}
          </div>
          <h4
            id="node-detail-title"
            ref={headingRef}
            tabIndex={-1}
            className="truncate text-sm font-semibold text-zinc-100 outline-none"
            title={data?.node.sublabel ?? data?.node.label}>
            {data?.node.kind === "file" ? shortPath(data.node.sublabel ?? data.node.label, data.cwd) : (data?.node.label ?? nodeId)}
            {data?.node.kind === "tool" && data.node.sublabel && <span className="font-normal text-zinc-400"> · {data.node.sublabel}</span>}
          </h4>
        </div>
        <button
          onClick={onClose}
          className="rounded px-2 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          aria-label="Close details"
          title="Close (Esc)"
        >
          ✕
        </button>
      </header>
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {state.status === "loading" && <p className="animate-pulse text-sm text-zinc-400">Loading details…</p>}
        {state.status === "error" && (
          <div className="space-y-2 text-sm">
            <p className="text-zinc-200">Couldn&apos;t load the details for this node.</p>
            <p className="font-mono text-xs text-zinc-400">{state.message}</p>
            <button
              onClick={() => {
                setState({ status: "loading" });
                setAttempt((a) => a + 1);
              }}
              className="rounded-md bg-zinc-800 px-2.5 py-1 text-xs text-zinc-100 hover:bg-zinc-700"
            >
              Try again
            </button>
          </div>
        )}
        {data?.tokens && (
          <div className="grid grid-cols-4 gap-2 text-center font-mono text-[11px]">
            {(
              [
                ["Input", data.tokens.input],
                ["Output", data.tokens.output],
                ["Cache read", data.tokens.cacheRead],
                ["Cache write", data.tokens.cacheCreation],
              ] as const
            ).map(([l, v]) => (
              <div key={l} className="rounded-md bg-zinc-900 px-1 py-1.5">
                <div className="text-zinc-100">{formatTokens(v)}</div>
                <div className="text-[10px] text-zinc-400">{l}</div>
              </div>
            ))}
          </div>
        )}
        {data && !isSub && calls.length > 1 && (
          <p className="text-xs text-zinc-400">
            {calls.length} calls · {formatDuration(calls.reduce((a, c) => a + (c.kind === "tool_call" ? c.durationMs ?? 0 : 0), 0))} total
          </p>
        )}
        {data?.events.map((e) =>
          isSub && e.kind === "tool_call" ? (
            <Block key={e.id} label="Result" tone="pink">
              {e.output === undefined ? (
                <Pre>running…</Pre>
              ) : (
                <FullText
                  text={e.output}
                  limit={12_000}
                  source={{ sessionId, event: fullTextRef(e, "output"), field: "output" }}
                  as="pre" className={preClass(e.isError)}
                />
              )}
            </Block>
          ) : (
            <EventItem
              key={`${e.kind}:${e.id}`}
              e={e}
              onJump={onJump}
              single={data.events.length === 1 || (data.node.kind === "tool" && calls.length === 1)}
              cwd={data.cwd}
              sessionId={sessionId}
            />
          ),
        )}
        {data && data.events.length === 0 && <p className="text-sm text-zinc-400">No details.</p>}
      </div>
    </aside>
  );
}
