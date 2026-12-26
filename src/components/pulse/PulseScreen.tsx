"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PulseBeat, PulseSession } from "@/lib/pulse";
import { pulseCells, type Rect } from "@/lib/pulse-layout";
import { agentLabel, formatDuration, formatTokens } from "@/lib/format";
import { LiveStatus } from "@/components/LiveUpdates";
import { PulseScene } from "./scene";

interface Snapshot {
  sessions: PulseSession[];
  liveCount: number;
  total: number;
  project: string | null;
  pinned: string | null;
  t: number;
}

const HEADER = 56;
const TICKER = 132;
/** Beats of a session that are replayed when it first appears, so the screen never starts dead. */
const INTRO_BEATS = 8;
const WAITING_MS = 60_000;

/** Identity of a beat for "is it new?": test runs and failures fire again when their result arrives. */
const beatKey = (b: PulseBeat) =>
  b.kind === "test" ? `${b.id}:${b.status}` : b.kind === "tool" && b.status === "error" ? `${b.id}:e` : b.id;

const BEAT_STYLE: Record<PulseBeat["kind"], { icon: string; cls: string }> = {
  prompt: { icon: "❯", cls: "text-sky-300" },
  reply: { icon: "✦", cls: "text-violet-300" },
  think: { icon: "∴", cls: "text-violet-300/70" },
  tool: { icon: "⚙", cls: "text-amber-300" },
  read: { icon: "▢", cls: "text-zinc-300" },
  file: { icon: "▤", cls: "text-emerald-300" },
  test: { icon: "●", cls: "text-zinc-300" },
  subagent: { icon: "⑂", cls: "text-pink-300" },
};

function beatClass(b: PulseBeat) {
  if (b.kind === "test") return b.status === "pass" ? "text-emerald-300" : b.status === "fail" ? "text-red-300" : b.status === "running" ? "text-amber-300" : "text-zinc-400";
  if (b.status === "error") return "text-red-300";
  return BEAT_STYLE[b.kind].cls;
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const read = () => setReduced(mq.matches);
    read();
    mq.addEventListener("change", read);
    return () => mq.removeEventListener("change", read);
  }, []);
  return reduced;
}

function useClock() {
  const [now, setNow] = useState<number>();
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/**
 * Agent Pulse: a full-screen, ambient view of what the agents are doing right now,
 * made for a second screen. Live sessions side by side (up to six), each as a
 * glowing core with its files in orbit, plus a ticker of the latest beats.
 */
export function PulseScreen({ project, pinned }: { project?: string; pinned?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PulseScene | null>(null);
  const seen = useRef(new Map<string, Set<string>>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [snap, setSnap] = useState<Snapshot>();
  const [conn, setConn] = useState<"connecting" | "open" | "error">("connecting");
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hud, setHud] = useState(true);
  const [paused, setPaused] = useState(false);
  const [idleMouse, setIdleMouse] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const reduced = useReducedMotion();
  const now = useClock();

  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (project) q.set("project", project);
    if (pinned) q.set("s", pinned);
    return q.toString();
  }, [project, pinned]);

  // Scene lifecycle.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scene = new PulseScene(canvas, { reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches });
    sceneRef.current = scene;
    scene.start();
    const pending = timers.current;
    return () => {
      for (const t of pending) clearTimeout(t);
      pending.clear();
      scene.destroy();
      sceneRef.current = null;
    };
  }, []);
  useEffect(() => sceneRef.current?.setReducedMotion(reduced), [reduced]);
  useEffect(() => sceneRef.current?.setPaused(paused), [paused]);

  // Viewport size → layout area (between header and ticker).
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  const area: Rect = useMemo(
    () => ({ x: 0, y: hud ? HEADER : 8, w: size.w, h: Math.max(200, size.h - (hud ? HEADER + TICKER : 16)) }),
    [size, hud],
  );
  useEffect(() => sceneRef.current?.setArea(area), [area]);

  const order = useRef<string[]>([]);
  const apply = useCallback((raw: Snapshot) => {
    // Sessions keep their place on screen: the server sorts by latest activity, which would swap them around.
    const rank = new Map(order.current.map((id, i) => [id, i]));
    const sessions = [...raw.sessions].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
    order.current = sessions.map((s) => s.id);
    const next = { ...raw, sessions };
    const scene = sceneRef.current;
    setSnap(next);
    if (!scene) return;
    scene.setSessions(next.sessions);
    const ids = new Set(next.sessions.map((s) => s.id));
    for (const id of [...seen.current.keys()]) if (!ids.has(id)) seen.current.delete(id);
    for (const s of next.sessions) {
      const known = seen.current.get(s.id);
      const keys = new Set(s.beats.map(beatKey));
      let fresh: PulseBeat[];
      let spacing: number;
      if (!known) {
        fresh = s.beats.slice(-INTRO_BEATS);
        spacing = 380;
      } else {
        fresh = s.beats.filter((b) => !known.has(beatKey(b)));
        // Spread a batch over the time until the next update, so it reads as a stream.
        spacing = Math.max(70, Math.min(320, 1400 / Math.max(1, fresh.length)));
      }
      seen.current.set(s.id, keys);
      fresh.forEach((b, i) => {
        const t = setTimeout(() => {
          timers.current.delete(t);
          sceneRef.current?.beat(s.id, b);
        }, 120 + i * spacing);
        timers.current.add(t);
      });
    }
  }, []);

  // Data: SSE nudges, throttled fetches, and a slow safety refresh.
  useEffect(() => {
    let inflight = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const load = async () => {
      if (inflight) {
        again = true;
        return;
      }
      inflight = true;
      try {
        const res = await fetch(`/api/pulse${query ? `?${query}` : ""}`, { cache: "no-store" });
        if (res.ok && !closed) apply((await res.json()) as Snapshot);
      } catch {
        /* next nudge retries */
      } finally {
        inflight = false;
        if (again && !closed) {
          again = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        void load();
      }, 700);
    };
    void load();
    const q = new URLSearchParams();
    if (project) q.set("project", project);
    if (pinned) q.set("s", pinned);
    const es = new EventSource(`/api/stream${q.size ? `?${q}` : ""}`);
    es.addEventListener("hello", () => setConn("open"));
    es.addEventListener("live", schedule);
    es.addEventListener("session-updated", schedule);
    es.onerror = () => setConn(es.readyState === EventSource.CLOSED ? "error" : "connecting");
    const slow = setInterval(() => void load(), 10_000);
    return () => {
      closed = true;
      es.close();
      clearInterval(slow);
      clearTimeout(timer);
    };
  }, [query, project, pinned, apply]);

  // Keep the screen awake while agents are live (second screen).
  const anyLive = Boolean(snap?.sessions.some((s) => s.live));
  useEffect(() => {
    if (!anyLive || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let cancelled = false;
    const acquire = () =>
      navigator.wakeLock.request("screen").then(
        (l) => (cancelled ? void l.release() : (lock = l)),
        () => {},
      );
    void acquire();
    const onVisible = () => document.visibilityState === "visible" && void acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, [anyLive]);

  // Fullscreen + hotkeys + hiding the cursor on an untouched screen.
  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    let t: ReturnType<typeof setTimeout> | undefined;
    const onMove = () => {
      setIdleMouse(false);
      clearTimeout(t);
      t = setTimeout(() => setIdleMouse(true), 3000);
    };
    onMove();
    window.addEventListener("mousemove", onMove);
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select")) return;
      const k = e.key.toLowerCase();
      if (k === "f") {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen?.().catch(() => {});
      } else if (k === "h") setHud((v) => !v);
      else if (k === " ") {
        e.preventDefault();
        setPaused((v) => !v);
      } else return;
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("keydown", onKey);
      clearTimeout(t);
    };
  }, []);

  const sessions = useMemo(() => snap?.sessions ?? [], [snap]);
  const cells = pulseCells(sessions.length, area);
  const ticker = useMemo(() => {
    const all: { s: PulseSession; b: PulseBeat }[] = [];
    for (const s of sessions) for (const b of s.beats.slice(-12)) if (b.kind !== "think") all.push({ s, b });
    return all.sort((a, b) => b.b.at - a.b.at).slice(0, 5);
  }, [sessions]);
  const nothingLive = snap !== undefined && !sessions.some((s) => s.live);
  const one = pinned ?? (sessions.length === 1 ? sessions[0].id : undefined);
  const dashboardQuery = new URLSearchParams({ ...(project ? { project } : {}), ...(one ? { s: one } : {}) }).toString();
  const dashboardHref = `/${dashboardQuery ? `?${dashboardQuery}` : ""}`;

  return (
    <div ref={rootRef} className={`relative h-screen w-screen overflow-hidden bg-[#05050a] ${idleMouse && fullscreen ? "cursor-none" : ""}`}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />

      {hud && (
        <header className="absolute inset-x-0 top-0 z-10 flex h-14 items-center gap-4 px-5" style={{ height: HEADER }}>
          <h1 className="flex items-baseline gap-2 text-base font-semibold tracking-tight text-zinc-100">
            <span className="text-violet-300">✦</span> Agent Pulse
            <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-violet-300">experimental</span>
            <span className="text-xs font-normal text-zinc-500">
              {snap ? `${snap.liveCount} live · ${snap.total} sessions${snap.project ? ` · ${snap.project.split("/").at(-1)}` : ""}${pinned ? " · pinned" : ""}` : "connecting…"}
            </span>
          </h1>
          <LiveStatus state={conn} />
          {paused && <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300">paused</span>}
          {reduced && <span className="text-[11px] text-zinc-500" title="Your system prefers reduced motion">reduced motion</span>}
          <div className={`ml-auto flex items-center gap-3 text-xs text-zinc-400 transition-opacity duration-500 ${idleMouse ? "opacity-0" : "opacity-100"}`}>
            <span className="hidden md:inline">
              <kbd className="font-mono text-zinc-300">F</kbd> fullscreen · <kbd className="font-mono text-zinc-300">H</kbd> hide panels ·{" "}
              <kbd className="font-mono text-zinc-300">Space</kbd> pause
            </span>
            <Link href={dashboardHref} className="rounded-md border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-zinc-300 hover:border-zinc-600 hover:text-zinc-100">
              ← Dashboard
            </Link>
          </div>
          <time className="font-mono text-sm tabular-nums text-zinc-300" suppressHydrationWarning>
            {now ? new Date(now).toLocaleTimeString("en-GB") : ""}
          </time>
        </header>
      )}

      {hud &&
        sessions.map((s, i) => cells[i] && <SessionCard key={s.id} s={s} rect={cells[i]} now={now} compact={sessions.length > 2} />)}

      {snap && sessions.length === 0 && (
        <div className="absolute inset-0 grid place-items-center p-8 text-center">
          <div className="max-w-md space-y-2">
            <p className="text-lg font-semibold text-zinc-100">No sessions yet</p>
            <p className="text-sm text-zinc-400">Start Claude Code, Codex or OpenCode. Sessions show up here as soon as the agent writes them.</p>
          </div>
        </div>
      )}
      {hud && nothingLive && sessions.length > 0 && (
        <p className="absolute inset-x-0 z-10 text-center text-xs text-zinc-500" style={{ bottom: TICKER + 8 }}>
          No live session right now: showing the most recent one. Live sessions appear here by themselves.
        </p>
      )}

      {hud && (
        <footer className="absolute inset-x-0 bottom-0 z-10 px-5 pb-4" style={{ height: TICKER }}>
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-zinc-500">Latest beats</div>
          <ol className="space-y-1 font-mono text-xs">
            <AnimatePresence initial={false}>
              {ticker.map(({ s, b }) => (
                <motion.li
                  key={`${s.id}:${b.id}`}
                  layout={!reduced}
                  initial={reduced ? false : { opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.3 }}
                  className="flex min-w-0 items-baseline gap-3"
                >
                  <span className="shrink-0 tabular-nums text-zinc-500">{new Date(b.at).toLocaleTimeString("en-GB")}</span>
                  {sessions.length > 1 && <span className="w-28 shrink-0 truncate text-zinc-500">{s.project}</span>}
                  <span className={`shrink-0 ${beatClass(b)}`}>
                    {BEAT_STYLE[b.kind].icon} {b.label}
                    {b.kind === "file" && (b.added || b.removed) ? (
                      <span className="ml-1.5">
                        <span className="text-emerald-400">+{b.added ?? 0}</span> <span className="text-red-400">−{b.removed ?? 0}</span>
                      </span>
                    ) : null}
                  </span>
                  {b.detail && <span className="min-w-0 truncate text-zinc-400">{b.detail}</span>}
                  {b.subagent && <span className="shrink-0 text-pink-300/70">subagent</span>}
                </motion.li>
              ))}
            </AnimatePresence>
          </ol>
        </footer>
      )}
    </div>
  );
}

function statusOf(s: PulseSession, now?: number) {
  if (!s.live) return { label: "ended", cls: "bg-zinc-800 text-zinc-400", detail: s.health.endLabel };
  if (now && s.lastEventAt && now - s.lastEventAt > WAITING_MS) {
    return { label: "waiting", cls: "bg-amber-500/15 text-amber-300", detail: `quiet for ${formatDuration(now - s.lastEventAt)}` };
  }
  return { label: "live", cls: "bg-emerald-500/15 text-emerald-300", detail: undefined };
}

function SessionCard({ s, rect, now, compact }: { s: PulseSession; rect: Rect; now?: number; compact: boolean }) {
  const status = statusOf(s, now);
  const last = s.beats.filter((b) => b.kind !== "think").at(-1);
  const t = s.health.lastTest;
  return (
    <div
      className="pointer-events-auto absolute z-10 rounded-xl border border-white/5 bg-zinc-950/55 px-3.5 py-3 shadow-2xl backdrop-blur-sm"
      style={{ left: rect.x + 16, top: rect.y + 10, width: Math.min(rect.w - 32, compact ? 330 : 400) }}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${status.cls}`}>
          {status.label === "live" && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 motion-safe:animate-pulse" />}
          {status.label}
        </span>
        <span className="rounded bg-zinc-800/80 px-1.5 py-0.5 font-mono text-zinc-300">{s.project}</span>
        {s.branch && <span className="truncate font-mono">⎇ {s.branch}</span>}
        <span className="text-zinc-500">{agentLabel(s.source)}</span>
      </div>
      <Link href={`/?s=${encodeURIComponent(s.id)}`} className="mt-1.5 line-clamp-2 block font-semibold leading-snug text-zinc-50 hover:text-violet-200" title="Open in the dashboard">
        {s.title}
      </Link>
      <p className="mt-1 truncate font-mono text-xs">
        {s.now ? (
          <span className="text-amber-300">
            <span className="inline-block motion-safe:animate-spin">◌</span> {s.now}
          </span>
        ) : status.detail ? (
          <span className="text-zinc-400">{status.detail}</span>
        ) : last ? (
          <span className={beatClass(last)}>
            {BEAT_STYLE[last.kind].icon} {last.label}
            {last.detail && <span className="text-zinc-400"> · {last.detail}</span>}
          </span>
        ) : null}
      </p>
      <dl className="mt-2 grid grid-cols-4 gap-2 text-[11px]">
        <Stat label="tokens" value={formatTokens(s.tokens)} hint={s.tokensPerMin ? `${formatTokens(s.tokensPerMin)}/min` : undefined} />
        <Stat label="calls" value={String(s.toolCalls)} hint={s.callsPerMin ? `${s.callsPerMin}/min` : undefined} />
        <Stat label="files" value={String(s.filesChanged)} />
        <Stat label="errors" value={String(s.errors)} warn={s.errors > 0} />
      </dl>
      {(t || s.health.loops > 0 || s.health.testWarnings > 0) && (
        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
          {t && (
            <span
              className={`rounded px-1.5 py-0.5 ring-1 ${t.status === "pass" ? "bg-emerald-500/10 text-emerald-300 ring-emerald-500/30" : t.status === "fail" ? "bg-red-500/10 text-red-300 ring-red-500/30" : "bg-zinc-800 text-zinc-300 ring-zinc-700"}`}
            >
              ● tests {t.status === "pass" ? "green" : t.status === "fail" ? "red" : t.status === "running" ? "running" : "no result"}
              {t.failed ? ` · ${t.failed} failed` : t.passed !== undefined ? ` · ${t.passed} passed` : ""}
            </span>
          )}
          {s.health.loops > 0 && (
            <span className="rounded bg-orange-500/15 px-1.5 py-0.5 text-orange-300 ring-1 ring-orange-500/30" title={s.health.loopLabel}>
              ↻ {s.health.loops} possible loop{s.health.loops === 1 ? "" : "s"}
            </span>
          )}
          {s.health.testWarnings > 0 && (
            <span className="max-w-full truncate rounded bg-orange-500/15 px-1.5 py-0.5 text-orange-300 ring-1 ring-orange-500/30" title={s.health.testWarningLabel}>
              ⚠ {s.health.testWarningLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, hint, warn }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-zinc-500">{label}</dt>
      <dd className={`font-mono text-sm tabular-nums ${warn ? "text-red-300" : "text-zinc-100"}`}>{value}</dd>
      {hint && <dd className="font-mono text-[10px] text-zinc-500">{hint}</dd>}
    </div>
  );
}
