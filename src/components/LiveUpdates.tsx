"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

/**
 * Subscribes to /api/stream and refreshes the server-rendered page when a
 * transcript changes or a hook event arrives (throttled).
 */
export function LiveUpdates({ throttleMs = 1500 }: { throttleMs?: number }) {
  const router = useRouter();
  // Only changes of the shown project (and the open session) refresh the page.
  const params = useSearchParams();
  const project = params?.get("project") ?? "";
  const selected = params?.get("s") ?? "";
  const [state, setState] = useState<"connecting" | "open" | "error">("connecting");
  const [lastUpdate, setLastUpdate] = useState<number>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pending, startTransition] = useTransition();
  // Start time of the refresh in flight (0: none); expires so a lost update can't block refreshes.
  const refreshing = useRef(0);
  useEffect(() => {
    if (!pending) refreshing.current = 0;
  }, [pending]);

  useEffect(() => {
    const q = new URLSearchParams();
    if (project) q.set("project", project);
    if (selected) q.set("s", selected);
    const es = new EventSource(`/api/stream${q.size ? `?${q}` : ""}`);
    // While the user navigates (clicked a link, URL not changed yet) a refresh would
    // compete with the navigation for the server: wait until it has landed.
    let clickedAt = 0;
    let clickedHref = "";
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.("a[href^='/']")) {
        clickedAt = Date.now();
        clickedHref = location.href;
      }
    };
    document.addEventListener("click", onClick, true);
    const navigating = () => location.href === clickedHref && Date.now() - clickedAt < 30_000;
    const schedule = () => {
      if (timer.current) return;
      timer.current = setTimeout(function tick() {
        // One refresh at a time; retry later while navigating or still refreshing.
        if (navigating() || Date.now() - refreshing.current < 15_000) {
          timer.current = setTimeout(tick, throttleMs);
          return;
        }
        timer.current = undefined;
        refreshing.current = Date.now();
        setLastUpdate(Date.now());
        startTransition(() => router.refresh());
      }, throttleMs);
    };
    es.addEventListener("hello", () => setState("open"));
    es.addEventListener("live", schedule);
    es.addEventListener("session-updated", schedule);
    es.onerror = () => setState(es.readyState === EventSource.CLOSED ? "error" : "connecting");
    return () => {
      es.close();
      document.removeEventListener("click", onClick, true);
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [router, throttleMs, project, selected]);

  return <LiveStatus state={state} lastUpdate={lastUpdate} />;
}

export function LiveStatus({ state, lastUpdate }: { state: "connecting" | "open" | "error"; lastUpdate?: number }) {
  const color = state === "open" ? "bg-emerald-400" : state === "error" ? "bg-red-500" : "bg-amber-400";
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-zinc-400" title="Agent Live: connection to the dashboard server (Claude Code and Codex transcripts, OpenCode database and Claude Code hooks)">
      <span className={`h-1.5 w-1.5 rounded-full ${color} ${state === "open" ? "motion-safe:animate-pulse" : ""}`} />
      {state === "open" ? "live" : state === "error" ? "disconnected" : "connecting…"}
      {lastUpdate && <span className="text-zinc-400">· updated {new Date(lastUpdate).toLocaleTimeString("en-GB")}</span>}
    </span>
  );
}

export function LiveBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
      <span className="relative flex h-1.5 w-1.5">
        <span className="absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full bg-emerald-400 opacity-75" />
        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
      </span>
      live
    </span>
  );
}
