"use client";

import { useState } from "react";
import type { FullTextField } from "@/lib/claude/fulltext";
import { hasTruncationMarker } from "@/lib/fulltext-ref";
import { Markdown } from "./Markdown";
import type { SessionEvent } from "@/lib/schema";

const CHUNK = 256 * 1024;

export interface FullTextSource {
  sessionId: string;
  event: Pick<SessionEvent, "id" | "agentId" | "origin" | "truncated"> & { omittedBytes?: number };
  field: FullTextField;
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const kb = (n: number) => (n >= 1024 * 1024 ? mb(n) : `${Math.round(n / 1024)} KB`);

function query({ sessionId, event, field }: FullTextSource, extra: Record<string, string>) {
  const q = new URLSearchParams({ event: event.id, field, ...(event.agentId ? { agent: event.agentId } : {}), ...extra });
  return `/api/sessions/${encodeURIComponent(sessionId)}/text?${q}`;
}

/**
 * Shows a (possibly capped) text. Capped texts can be loaded in full from the
 * transcript, 256 KB at a time, or downloaded; lines too large to parse only
 * offer the raw download.
 */
export function FullText({
  text,
  source,
  limit = 6000,
  as: Tag = "p",
  className = "",
  hiddenChars = 0,
  capped: cappedProp,
}: {
  text: string;
  source?: FullTextSource;
  /** Characters shown before "show all". */
  limit?: number;
  /** Element the text is shown in (props must stay serializable: this is used from server components). */
  as?: "p" | "pre" | "markdown";
  className?: string;
  /** Characters the server left out of `text` to keep the page small (see clipText). */
  hiddenChars?: number;
  /** Whether the text was capped while parsing; detected from `text` if omitted. */
  capped?: boolean;
}) {
  const render = (t: string) =>
    Tag === "markdown" ? <Markdown text={t} className={className} /> : <Tag className={className}>{t}</Tag>;
  const [loaded, setLoaded] = useState<{ text: string; total: number; done: boolean } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "error" | "oversized">("idle");
  const [rawBytes, setRawBytes] = useState<number>();
  const ev = source?.event;
  // Per field: the event flag says *something* was cut; the marker says it was this text.
  const capped =
    Boolean(ev?.truncated) &&
    (cappedProp ??
      (hasTruncationMarker(text) || (ev?.origin === "hook" && text.includes("… (truncated)"))));

  async function loadNext(length = CHUNK) {
    if (!source) return;
    setState("loading");
    try {
      const res = await fetch(query(source, { offset: String(loaded?.text.length ?? 0), length: String(length) }));
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      if (j.oversized) {
        setRawBytes(j.bytes);
        setState("oversized");
        return;
      }
      setLoaded((prev) => ({ text: (prev?.text ?? "") + j.text, total: j.total, done: j.done }));
      setState("idle");
    } catch {
      setState("error");
    }
  }

  const btn = "rounded border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50";
  const shown = loaded ? loaded.text : expanded ? text : text.slice(0, limit);
  const hidden = !loaded && (hiddenChars > 0 || (!expanded && text.length > limit));

  // A line too large to parse: nothing but the raw download.
  if (ev?.omittedBytes && source) {
    return (
      <div className="space-y-1.5">
        {render(text)}
        <a className={btn} href={query(source, { raw: "1" })} download>
          Download raw transcript line ({mb(ev.omittedBytes)})
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {render(shown + (hidden ? "…" : ""))}
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
        {hidden && !capped && (
          <button
            className={btn}
            disabled={state === "loading"}
            onClick={() => (hiddenChars > 0 ? loadNext(1024 * 1024) : setExpanded(true))}
          >
            {state === "loading" ? "Loading…" : `Show all (${(text.length + hiddenChars).toLocaleString("en-US")} chars)`}
          </button>
        )}
        {capped && ev?.origin === "hook" && (
          <span>Full text not available: this live event was shortened when it was stored.</span>
        )}
        {capped && ev?.origin !== "hook" && source && state !== "oversized" && (!loaded || !loaded.done) && (
          <button className={btn} onClick={() => loadNext()} disabled={state === "loading"}>
            {state === "loading"
              ? "Loading…"
              : loaded
                ? `Load next ${kb(CHUNK)} (${kb(loaded.text.length)} of ${kb(loaded.total)})`
                : "Load full text"}
          </button>
        )}
        {capped && ev?.origin !== "hook" && source && state !== "oversized" && (
          <a className={btn} href={query(source, { download: "1" })} download>
            Download
          </a>
        )}
        {loaded?.done && <span>Full text loaded ({kb(loaded.total)}).</span>}
        {state === "error" && <span className="text-red-300">Could not load the text from the transcript.</span>}
        {state === "oversized" && source && (
          <a className={btn} href={query(source, { raw: "1" })} download>
            Too large to show: download raw transcript line ({rawBytes ? mb(rawBytes) : "?"})
          </a>
        )}
      </div>
    </div>
  );
}
