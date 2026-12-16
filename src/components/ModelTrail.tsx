"use client";

import { useState } from "react";
import { readReasons, type Turn } from "@/lib/model-trail";

export function ModelTrail({ turns, sessionId }: { turns: Turn[]; sessionId: string }) {
  const [reasons, setReasons] = useState(new Map<string, string>());
  const [status, setStatus] = useState("");
  if (!turns.length) return null;
  return (
    <details open={new Set(turns.flatMap(t => t.models)).size > 1}
      className="mb-3 max-h-44 shrink-0 overflow-auto rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-2 text-xs">
      <summary className="cursor-pointer font-semibold text-zinc-200">Models by turn</summary>
      <ol className="my-3 flex flex-wrap items-center gap-2">
        {turns.map((t, i) => {
          const previous = turns[i - 1]?.models.at(-1);
          const switched = previous && t.models.length && previous !== t.models[0];
          return <li key={t.id} className="max-w-full rounded-lg bg-zinc-800 px-3 py-2">
            <span className="text-zinc-400">Turn {i + 1} </span>
            {switched ? <span className="text-amber-300">↪ Switch · </span> : null}
            <span className="break-all font-mono text-sky-200">{t.models.join(" → ") || "Unknown"}</span>
            {reasons.has(t.id) && <div className="mt-1 text-violet-300">Routing reason · {reasons.get(t.id)}</div>}
          </li>;
        })}
      </ol>
      <label className="text-zinc-400">Optional routing events · local JSONL
        <input type="file" accept=".jsonl,.ndjson" className="ml-2 max-w-full file:cursor-pointer file:text-sky-300"
          onChange={async e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setReasons(new Map());
            if (file.size > 10 * 1024 * 1024) return setStatus("Maximum size: 10 MB");
            try {
              const matches = readReasons(await file.text(), sessionId, turns);
              setReasons(matches);
              setStatus(matches.size + " matching turns");
            } catch { setStatus("Could not read file"); }
          }} />
      </label>
      <span role="status" className="text-zinc-400">{status}</span>
    </details>
  );
}
