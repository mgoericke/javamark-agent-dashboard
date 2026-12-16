"use client";

import { createContext, useMemo, useState, type ReactNode } from "react";
import { modelLabels, readReasons, type Turn } from "@/lib/model-trail";

export const ModelLabels = createContext<ReturnType<typeof modelLabels>>(new Map());

export function ModelTrail({ turns, sessionId, eventNodes, children }: {
  turns: Turn[];
  sessionId: string;
  eventNodes?: Record<string, string>;
  children: ReactNode;
}) {
  const [reasons, setReasons] = useState(new Map<string, string>());
  const [status, setStatus] = useState("");
  const labels = useMemo(() => modelLabels(turns, eventNodes, reasons), [turns, eventNodes, reasons]);
  return (
    <ModelLabels value={labels}>
      {children}
      {labels.size > 0 && (
        <details className="mt-2 shrink-0 text-xs text-zinc-400">
          <summary className="cursor-pointer hover:text-zinc-200">Routing details{status ? " · " + status : ""}</summary>
          <p className="my-2">Hover over an agent for the full model name. ↪ marks a model switch. Imported reasons stay in this tab.</p>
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
                  setStatus(matches.size === 1 ? "1 matching turn" : matches.size + " matching turns");
                } catch { setStatus("Could not read file"); }
              }} />
          </label>
          <span className="sr-only" role="status">{status}</span>
        </details>
      )}
    </ModelLabels>
  );
}
