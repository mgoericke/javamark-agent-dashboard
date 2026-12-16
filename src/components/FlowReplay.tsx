"use client";

import "@xyflow/react/dist/style.css";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  useReactFlow,
} from "@xyflow/react";
import { AnimatePresence, motion } from "motion/react";
import { createContext, memo, use, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { layoutFlow, type FlowGraph, type FlowNode, type FlowNodeKind } from "@/lib/graph";
import { flowViewport, isLongGraph, type FlowView } from "@/lib/flow-view";
import { formatClock } from "@/lib/format";
import { PathText } from "./Names";
import { ModelLabels } from "./ModelTrail";
import { KIND_TITLE, NodeDetailPanel } from "./NodeDetailPanel";
import { useWideLayout } from "./DetailLayout";
import { ParticleLayer, type ParticleEdge } from "./ParticleLayer";

type NodeData = Record<string, unknown> &
  FlowNode & {
    visible: boolean;
    active: boolean;
    count: number;
    picked: boolean;
    wow: boolean;
    canCollapse: boolean;
    /** The node's possible loop has happened by the replay cursor. */
    looping: boolean;
    /** Tests node: result of the last test run by the replay cursor, and the counts so far. */
    testStatus?: "pass" | "fail" | "unknown";
    testRuns: number;
    testFails: number;
    /** File node that has only been read (not changed) by the replay cursor. */
    readOnly: boolean;
  };
type FlowRFNode = Node<NodeData, "agentNode">;

export const KIND_STYLE: Record<FlowNodeKind, { ring: string; bg: string; text: string; icon: string; glow: string; dot: string }> = {
  prompt: { ring: "border-sky-500/60", bg: "bg-sky-950/70", text: "text-sky-200", icon: "❯", glow: "rgba(56,189,248,.55)", dot: "bg-sky-400" },
  agent: { ring: "border-violet-500/60", bg: "bg-violet-950/70", text: "text-violet-200", icon: "✦", glow: "rgba(167,139,250,.55)", dot: "bg-violet-400" },
  tool: { ring: "border-amber-500/60", bg: "bg-amber-950/60", text: "text-amber-200", icon: "⚙", glow: "rgba(251,191,36,.55)", dot: "bg-amber-400" },
  subagent: { ring: "border-pink-500/60", bg: "bg-pink-950/60", text: "text-pink-200", icon: "⑂", glow: "rgba(244,114,182,.55)", dot: "bg-pink-400" },
  file: { ring: "border-emerald-500/60", bg: "bg-emerald-950/60", text: "text-emerald-200", icon: "▤", glow: "rgba(52,211,153,.55)", dot: "bg-emerald-400" },
  turn: { ring: "border-zinc-600 border-dashed", bg: "bg-zinc-900/80", text: "text-zinc-200", icon: "⊞", glow: "rgba(167,139,250,.45)", dot: "bg-zinc-500" },
};

/** A file that was only read so far: quieter than a changed one. */
const READ_FILE_STYLE = { ...KIND_STYLE.file, ring: "border-zinc-600 border-dashed", bg: "bg-zinc-900/70", text: "text-zinc-300", icon: "▢" };

/** Node actions come from context so node objects stay plain, cacheable data. */
const NodeActions = createContext<{ pick: (n: FlowNode) => void; toggleTurn: (turn: number) => void }>({
  pick: () => {},
  toggleTurn: () => {},
});

const AgentNode = memo(function AgentNode({ data }: NodeProps<FlowRFNode>) {
  const st = data.readOnly ? READ_FILE_STYLE : KIND_STYLE[data.kind];
  const actions = use(NodeActions);
  const model = use(ModelLabels).get(data.id);
  const title = model || data.kind === "tool" ? [model?.title ?? data.label, data.sublabel].filter(Boolean).join("\n") : data.sublabel ?? data.label;
  const name = model ? `Agent: ${model.title}` : `${KIND_TITLE[data.kind]}: ${data.kind === "file" ? (data.sublabel ?? data.label) : data.label}`;
  return (
    <AnimatePresence>
      {data.visible && (
        <motion.div
          initial={{ opacity: 0, scale: 0.6, y: 8 }}
          animate={{
            opacity: 1,
            scale: data.active && data.wow ? [1, 1.06, 1] : 1,
            y: 0,
            boxShadow: data.active ? `0 0 28px 4px ${st.glow}` : "0 0 0 0 rgba(0,0,0,0)",
          }}
          exit={{ opacity: 0, scale: 0.6 }}
          transition={
            data.active && data.wow
              ? { scale: { duration: 1.1, repeat: Infinity, ease: "easeInOut" }, default: { type: "spring", stiffness: 320, damping: 24 } }
              : { type: "spring", stiffness: 320, damping: 24 }
          }
          role="button"
          tabIndex={0}
          data-node-id={data.id}
          aria-label={data.kind === "turn" ? `${data.label}, collapsed. Press Enter to expand.` : name}
          aria-pressed={data.kind === "turn" ? undefined : data.picked}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              actions.pick(data);
            }
          }}
          className={`w-56 cursor-pointer rounded-xl border ${data.looping ? "border-orange-400/80 ring-1 ring-orange-400/40" : data.testStatus === "fail" ? "border-red-400/80 ring-1 ring-red-400/40" : data.testStatus === "pass" ? "border-emerald-400/80 ring-1 ring-emerald-400/30" : st.ring} ${st.bg} px-3 py-2 backdrop-blur transition-[outline] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-300 ${
            data.picked ? "outline outline-2 outline-offset-2 outline-white/80" : "hover:outline hover:outline-1 hover:outline-white/30"
          }`}
          title={title}
        >
          <Handle type="target" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-zinc-500" />
          <div className="flex items-center gap-2">
            <span className={`${st.text} text-sm`} aria-hidden>
              {model?.switched ? <span className="text-amber-300">↪</span> : st.icon}
            </span>
            {data.kind === "file" ? (
              <PathText path={data.label} className={`text-xs font-semibold ${st.text}`} />
            ) : (
              <span className={`truncate text-xs font-semibold ${st.text}`}>{model?.label ?? data.label}</span>
            )}
            {data.count > 1 && (
              <motion.span
                key={data.count}
                initial={{ scale: 1.6 }}
                animate={{ scale: 1 }}
                className="ml-auto rounded-full bg-black/40 px-1.5 font-mono text-[11px] text-zinc-200"
                title={`${data.count} times`}
              >
                ×{data.count}
              </motion.span>
            )}
            {data.errors > 0 && (
              <span className="shrink-0 whitespace-nowrap rounded bg-red-500/20 px-1 font-mono text-[11px] text-red-300" title={`${data.errors} failed`}>
                {data.errors} failed
              </span>
            )}
            {data.canCollapse && (
              <button
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (data.turn !== undefined) actions.toggleTurn(data.turn);
                }}
                onKeyDown={(ev) => ev.stopPropagation()}
                className="nodrag ml-auto rounded px-1 text-xs leading-none text-zinc-400 hover:bg-black/40 hover:text-zinc-100"
                title="Collapse this turn"
                aria-label="Collapse this turn"
              >
                ⊟
              </button>
            )}
          </div>
          {data.sublabel && data.kind !== "file" && <div className="mt-0.5 truncate text-[11px] text-zinc-300">{data.sublabel}</div>}
          {data.testStatus && (
            <div
              className={`mt-1 flex items-center gap-1.5 text-[11px] font-medium ${data.testStatus === "pass" ? "text-emerald-300" : data.testStatus === "fail" ? "text-red-300" : "text-zinc-300"}`}
              title={`${data.testRuns} test run${data.testRuns === 1 ? "" : "s"} so far, ${data.testFails} red`}
            >
              <span className={`h-2 w-2 rounded-full ${data.testStatus === "pass" ? "bg-emerald-400" : data.testStatus === "fail" ? "bg-red-400" : "bg-zinc-400"}`} aria-hidden />
              last run {data.testStatus === "pass" ? "green" : data.testStatus === "fail" ? "red" : "without result"}
              {data.testRuns > 1 && <span className="font-normal text-zinc-400">· {data.testFails}/{data.testRuns} red</span>}
            </div>
          )}
          {data.looping && (
            <div
              className="mt-1 flex items-center gap-1 text-[11px] font-medium text-orange-300"
              title={`Possible loop: the same call with the same input ran ${data.loop}× without a file change in between`}
            >
              <span aria-hidden>↻</span> possible loop · {data.loop}× same input
            </div>
          )}
          <Handle type="source" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-zinc-500" />
        </motion.div>
      )}
    </AnimatePresence>
  );
});

const nodeTypes = { agentNode: AgentNode };

const GLOW_COLOR: Record<FlowNodeKind, string> = {
  prompt: "rgba(56,189,248,0.9)",
  agent: "rgba(167,139,250,0.9)",
  tool: "rgba(251,191,36,0.9)",
  subagent: "rgba(244,114,182,0.9)",
  file: "rgba(52,211,153,0.9)",
  turn: "rgba(167,139,250,0.9)",
};

/** Pulse effects in Agent Flow (particles, pulsing): remembered per browser, off for prefers-reduced-motion. The second-screen view is Agent Pulse (/pulse). */
function useWowMode(): [boolean, (v: boolean) => void, boolean] {
  const [state, setState] = useState<{ wow: boolean; reduced: boolean }>({ wow: false, reduced: false });
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const read = () => {
      const stored = window.localStorage.getItem("wow-mode");
      setState({ reduced: mq.matches, wow: !mq.matches && stored !== "off" });
    };
    read();
    mq.addEventListener("change", read);
    return () => mq.removeEventListener("change", read);
  }, []);
  const set = useCallback((v: boolean) => {
    window.localStorage.setItem("wow-mode", v ? "on" : "off");
    setState((s) => ({ ...s, wow: v && !s.reduced }));
  }, []);
  return [state.wow, set, state.reduced];
}

/**
 * Camera. While following, the viewport glides toward a goal with an exponential
 * ease in one requestAnimationFrame loop (no overlapping viewport animations), and
 * the goal only moves when the active node leaves a comfortable inner area, so the
 * camera doesn't chase every single event. Otherwise it keeps the chosen view (see
 * `flowViewport`) as the graph grows or its area is resized, until the user moves it.
 */
function Camera({
  target,
  follow,
  fullscreen,
  view,
  center,
  box,
}: {
  target?: { x: number; y: number };
  follow: boolean;
  fullscreen: boolean;
  /** Undefined: the user moved the camera, leave it alone. */
  view?: { x: number; y: number; zoom: number };
  center?: { x: number; y: number; nonce: number };
  box: RefObject<HTMLDivElement | null>;
}) {
  const { setViewport, getViewport, viewportInitialized } = useReactFlow();
  const goal = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const placed = useRef(false);
  const y = target?.y;

  useEffect(() => {
    if (!follow || y === undefined || !box.current) return;
    const w = box.current.clientWidth;
    const h = box.current.clientHeight;
    // Fixed horizontal framing of the columns (prompt … files), only y follows.
    const zoom = Math.max(0.7, Math.min(fullscreen ? 1 : 0.9, w / 1450));
    const cx = 712;
    const cy = y + 24;
    const ref = goal.current ?? getViewport();
    const sx = cx * ref.zoom + ref.x;
    const sy = cy * ref.zoom + ref.y;
    const comfortable =
      Math.abs(ref.zoom - zoom) < 0.01 && sx > w * 0.15 && sx < w * 0.8 && sy > h * 0.22 && sy < h * 0.72;
    if (!comfortable) goal.current = { zoom, x: w * 0.5 - cx * zoom, y: h * 0.45 - cy * zoom };
  }, [follow, y, fullscreen, box, getViewport]);

  useEffect(() => {
    if (!follow) {
      goal.current = null;
      return;
    }
    let raf = 0;
    let last = performance.now();
    const loop = (t: number) => {
      const dt = Math.min(64, t - last);
      last = t;
      const g = goal.current;
      if (g) {
        const v = getViewport();
        const k = 1 - Math.exp(-dt / 180);
        const next = { x: v.x + (g.x - v.x) * k, y: v.y + (g.y - v.y) * k, zoom: v.zoom + (g.zoom - v.zoom) * k };
        const done = Math.abs(g.x - next.x) < 0.5 && Math.abs(g.y - next.y) < 0.5 && Math.abs(g.zoom - next.zoom) < 0.001;
        void setViewport(done ? g : next);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [follow, getViewport, setViewport]);

  const vx = view?.x;
  const vy = view?.y;
  const vz = view?.zoom;
  useEffect(() => {
    if (follow || !viewportInitialized || vx === undefined || vy === undefined || vz === undefined) return;
    // The first placement is instant, so the page doesn't open with a camera flight.
    void setViewport({ x: vx, y: vy, zoom: vz }, { duration: placed.current ? 350 : 0 });
    placed.current = true;
  }, [follow, viewportInitialized, vx, vy, vz, setViewport]);

  useEffect(() => {
    if (!center) return;
    // Leave room for the detail panel on the right.
    void setViewport(
      { zoom: 1, x: (box.current?.clientWidth ?? 1200) / 2 - (center.x + 312), y: (box.current?.clientHeight ?? 540) / 2 - (center.y + 24) },
      { duration: 450 },
    );
  }, [center, setViewport, box]);
  return null;
}

/** Size of an element; small changes are ignored. */
function useBoxSize(box: RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState<{ w: number; h: number }>();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let id: ReturnType<typeof setTimeout> | undefined;
    const read = () =>
      setSize((s) => {
        const next = { w: el.clientWidth, h: el.clientHeight };
        return s && Math.abs(next.w - s.w) < 24 && Math.abs(next.h - s.h) < 24 ? s : next;
      });
    read();
    const ro = new ResizeObserver(() => {
      clearTimeout(id);
      id = setTimeout(read, 150);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      clearTimeout(id);
    };
  }, [box]);
  return size;
}

/** Fullscreen via the Fullscreen API, falling back to a fixed overlay. */
function useFullscreen() {
  const ref = useRef<HTMLDivElement>(null);
  const [native, setNative] = useState(false);
  const [overlay, setOverlay] = useState(false);

  useEffect(() => {
    const onChange = () => setNative(document.fullscreenElement === ref.current && ref.current !== null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggle = useCallback(async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      return;
    }
    if (overlay) {
      setOverlay(false);
      return;
    }
    const el = ref.current;
    if (el?.requestFullscreen && document.fullscreenEnabled) {
      // Some embedded browsers accept the request but never enter fullscreen
      // (or never settle the promise): wait briefly, then fall back to the overlay.
      await Promise.race([el.requestFullscreen().catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
      if (document.fullscreenElement === el) return;
    }
    setOverlay(true);
  }, [overlay]);

  const exitOverlay = useCallback(() => setOverlay(false), []);
  return { ref, active: native || overlay, overlay, toggle, exitOverlay };
}
/** Height of the bar with the view switch (`h-9`). */
const VIEW_BAR = 36;
const SPEEDS = [1, 2, 4, 8];
const NONE = new Set<number>();

/** Long sessions start with all but the last few turns collapsed. */
const KEEP_OPEN = 3;
const COLLAPSE_FROM = 6;
const defaultCollapsed = (turns: number) =>
  new Set(turns > COLLAPSE_FROM ? Array.from({ length: turns - KEEP_OPEN }, (_, i) => i) : []);

const SHORTCUTS: [string, string][] = [
  ["Space", "Play / pause"],
  ["← →", "Previous / next step"],
  ["⇧ ← →", "Previous / next turn"],
  ["1 – 4", "Speed 1× / 2× / 4× / 8×"],
  ["C", "Camera follows activity"],
  ["W", "Pulse effects on / off"],
  ["F", "Fullscreen"],
  ["Enter", "Open the focused node"],
  ["Esc", "Close details, leave fullscreen"],
  ["J  K", "Next / previous session"],
];

const PIECES: [string, string][] = [
  ["Agent Flow", "this graph"],
  ["Agent Replay", "play the session back, 1–8×"],
  ["Agent Inspector", "details of a clicked node"],
  ["Agent Ledger", "tokens, calls, failures, tools"],
  ["Agent Timeline", "every event, with diffs"],
  ["Agent Live", "hooks + plugin for live updates"],
  ["Agent Pulse", "second-screen view (/pulse); ✦ Pulse here: particle effects"],
];

function HelpPopover({ onClose }: { onClose: () => void }) {
  return (
    <div
      role="dialog"
      aria-label="Legend and keyboard shortcuts"
      className="absolute bottom-3 right-3 top-3 z-30 w-80 overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-950/95 p-4 text-xs text-zinc-300 shadow-2xl backdrop-blur"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-semibold text-zinc-100">How to read the graph</span>
        <button onClick={onClose} className="rounded px-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" aria-label="Close help">
          ✕
        </button>
      </div>
      <ul className="space-y-1">
        {(["prompt", "agent", "tool", "subagent", "file", "turn"] as const).map((k) => (
          <li key={k} className="flex items-center gap-2">
            <span className={`w-4 text-center ${KIND_STYLE[k].text}`}>{KIND_STYLE[k].icon}</span>
            <span className="w-16 font-semibold text-zinc-100">{KIND_TITLE[k]}</span>
            <span className="text-zinc-400">
              {
                {
                  prompt: "what you asked",
                  agent: "the model working on it",
                  tool: "tool calls, grouped by tool",
                  subagent: "a delegated subagent",
                  file: "files changed (solid) or only read (dashed ▢)",
                  turn: "a collapsed turn, click to expand",
                }[k]
              }
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-zinc-400">
        <span className="font-mono text-zinc-200">×9</span> = called 9 times,{" "}
        <span className="text-red-300">1 failed</span> = failed calls.
      </p>
      <div className="mt-3 mb-1 font-semibold text-zinc-100">The pieces</div>
      <dl className="grid grid-cols-[6.5rem_1fr] gap-x-2 gap-y-1">
        {PIECES.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-zinc-100">{k}</dt>
            <dd className="text-zinc-400">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 mb-1 font-semibold text-zinc-100">Keyboard</div>
      <dl className="grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-1">
        {SHORTCUTS.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="font-mono text-zinc-100">{k}</dt>
            <dd className="text-zinc-400">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const ctl = (on: boolean) =>
  `min-h-7 rounded-md px-2 text-xs transition-colors ${on ? "bg-zinc-700 text-zinc-50" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"}`;

export function FlowReplay({ graph: rawGraph, sessionId }: { graph: FlowGraph; sessionId: string }) {
  const [collapsed, setCollapsed] = useState<Set<number>>(() => defaultCollapsed(rawGraph.turns));
  // New turns arriving live: keep older ones collapsed when the session gets long.
  const [prevTurns, setPrevTurns] = useState(rawGraph.turns);
  if (prevTurns !== rawGraph.turns) {
    setPrevTurns(rawGraph.turns);
    if (rawGraph.turns > COLLAPSE_FROM) {
      setCollapsed((c) => new Set([...c, ...Array.from({ length: Math.max(0, rawGraph.turns - KEEP_OPEN) }, (_, i) => i).filter((t) => t >= prevTurns - KEEP_OPEN)]));
    }
  }
  // "auto": the whole session while it stays readable, else the newest turns.
  // Undefined once the user moved the camera.
  const [view, setView] = useState<FlowView | undefined>("auto");
  const toggleTurn = useCallback((turn: number) => {
    setView(undefined); // keep the clicked turn where it is
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(turn)) next.delete(turn);
      else next.add(turn);
      return next;
    });
  }, []);

  // Replay steps don't depend on the layout, so the cursor is computed from the raw graph.
  const last = rawGraph.steps.length - 1;
  const [step, setStep] = useState(last);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [picked, setPicked] = useState<string>();
  const [help, setHelp] = useState(false);
  const [wowSetting, setWow, reducedMotion] = useWowMode();
  const [follow, setFollow] = useState(false);
  const [followHint, setFollowHint] = useState(false);
  // Side-by-side layout: the graph fills its column instead of a fixed height.
  const fill = useWideLayout();
  const [center, setCenterOn] = useState<{ id: string; nonce: number }>();
  const { ref: fsRef, active: isFull, overlay, toggle: toggleFullscreen, exitOverlay } = useFullscreen();
  const returnFocus = useRef<string | undefined>(undefined);
  const boxRef = useRef<HTMLDivElement>(null);
  // Graph plus view switch. Measured as one, so showing the switch can't change the answer to "is it long?".
  const areaRef = useRef<HTMLDivElement>(null);
  const area = useBoxSize(areaRef);
  const [prevFull, setPrevFull] = useState(isFull);
  if (prevFull !== isFull) {
    setPrevFull(isFull);
    setView("auto");
  }

  // Keep showing the newest state when live updates add steps, unless replaying.
  const [prevLast, setPrevLast] = useState(last);
  if (prevLast !== last) {
    setPrevLast(last);
    if (!playing && step === prevLast) setStep(last);
  }

  const cursor = rawGraph.steps[Math.max(0, step)] ?? 0;
  const prevCursor = rawGraph.steps[Math.max(0, step - 1)] ?? -1;

  // Turn start times, for turn-wise stepping and for collapsing behind the playhead.
  const turnStarts = useMemo(() => {
    const starts: number[] = [];
    for (const n of rawGraph.nodes) if (n.kind === "prompt" && n.turn !== undefined) starts[n.turn] = n.appearAt;
    return starts;
  }, [rawGraph.nodes]);

  // Replay mode (playing, paused or scrubbing before the end) uses one fully
  // expanded layout for the whole session: nodes only fade in, nothing moves.
  // Collapsed turns are for the overview at the newest state.
  const replaying = playing || step < last;
  const graph = useMemo(() => layoutFlow(rawGraph, replaying ? NONE : collapsed), [rawGraph, replaying, collapsed]);
  const wow = wowSetting && (playing || isFull);

  const startPlay = useCallback(() => {
    if (step >= last) setStep(0);
    setFollow(true);
    setFollowHint(false);
    setPlaying(true);
  }, [step, last]);
  const stopPlay = useCallback(() => setPlaying(false), []);

  useEffect(() => {
    if (!playing) return;
    const id = setTimeout(() => {
      setStep(Math.min(last, step + 1));
      if (step + 1 >= last) {
        setPlaying(false);
        setFollow(false);
        setView("auto");
      }
    }, 450 / speed);
    return () => clearTimeout(id);
  }, [playing, step, last, speed]);

  const pick = useCallback((id: string | undefined) => {
    if (id) returnFocus.current = id;
    setPicked((p) => (p === id ? undefined : id));
  }, []);
  const actions = useMemo(
    () => ({
      pick: (n: FlowNode) => (n.kind === "turn" && n.turn !== undefined ? toggleTurn(n.turn) : pick(n.id)),
      toggleTurn,
    }),
    [pick, toggleTurn],
  );
  const closePanel = useCallback(() => {
    setPicked(undefined);
    const id = returnFocus.current;
    if (id) setTimeout(() => document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)?.focus(), 0);
  }, []);

  // Per tick only the nodes whose state changed get a new object, so React Flow and
  // the memoized AgentNode skip everything else.
  const [cache] = useState(() => new Map<string, { src: FlowNode; key: string; node: FlowRFNode }>());
  const nodes: FlowRFNode[] = useMemo(() => {
    const out = graph.nodes.map((n) => {
      const count = n.hits.filter((h) => h <= cursor).length;
      const active = playing || step < last ? n.appearAt === cursor || n.hits.some((h) => h > prevCursor && h <= cursor) : false;
      const visible = n.appearAt <= cursor;
      const isPicked = n.id === picked;
      const canCollapse = n.kind === "prompt" && n.turn !== undefined && !replaying;
      const looping = n.loop !== undefined && cursor >= (n.loopAt ?? 0);
      const runs = n.tests?.filter((r) => r.at <= cursor) ?? [];
      const lastRun = runs.at(-1)?.status;
      const testStatus = lastRun === "fail" || lastRun === "pass" || lastRun === "unknown" ? lastRun : undefined;
      const testFails = runs.filter((r) => r.status === "fail").length;
      const readOnly = n.kind === "file" && !(n.changedAt !== undefined && n.changedAt <= cursor);
      const key = `${visible}|${active}|${count}|${isPicked}|${wow}|${canCollapse}|${looping}|${runs.length}|${testStatus}|${readOnly}`;
      const hit = cache.get(n.id);
      if (hit && hit.src === n && hit.key === key) return hit.node;
      const node: FlowRFNode = {
        id: n.id,
        type: "agentNode",
        position: { x: n.x, y: n.y },
        data: {
          ...n,
          visible,
          active,
          count,
          picked: isPicked,
          wow,
          canCollapse,
          looping,
          testStatus,
          testRuns: runs.length,
          testFails,
          readOnly,
        },
        draggable: false,
        selectable: false,
        focusable: false,
      };
      cache.set(n.id, { src: n, key, node });
      return node;
    });
    return out;
  }, [cache, graph.nodes, cursor, prevCursor, playing, step, last, picked, wow, replaying]);

  // Camera focus: the lowest visible node of the turn that was touched last. The
  // layout grows downward in time, so this point only moves down during a replay
  // and the camera never swings back and forth between nodes of one turn. File
  // nodes are shared across turns and don't count.
  const focus = useMemo(() => {
    let latest: FlowNode | undefined;
    let latestT = -1;
    for (const n of graph.nodes) {
      if (n.kind === "file" || n.appearAt > cursor) continue;
      const t = Math.max(n.appearAt, ...n.hits.filter((h) => h <= cursor));
      if (t >= latestT) {
        latest = n;
        latestT = t;
      }
    }
    if (!latest) return undefined;
    let low = latest;
    for (const n of graph.nodes) {
      if (n.kind !== "file" && n.turn === latest.turn && n.appearAt <= cursor && n.y > low.y) low = n;
    }
    return low;
  }, [graph.nodes, cursor]);

  const isLong = useMemo(() => !!area && isLongGraph(graph, { w: area.w, h: area.h - VIEW_BAR }), [graph, area]);
  const shown = view === "auto" ? (isLong ? "latest" : "all") : view;
  const viewport = useMemo(
    () => (area && shown ? flowViewport(graph, { w: area.w, h: area.h - (isLong ? VIEW_BAR : 0) }, shown, focus?.turn) : undefined),
    [graph, area, isLong, shown, focus?.turn],
  );

  const centerTarget = useMemo(() => {
    if (!center) return undefined;
    const n = graph.nodes.find((x) => x.id === center.id);
    return n ? { x: n.x, y: n.y, nonce: center.nonce } : undefined;
  }, [center, graph.nodes]);

  const stepToTurn = useCallback(
    (dir: 1 | -1) => {
      const target = dir > 0 ? turnStarts.find((s) => s !== undefined && s > cursor) : [...turnStarts].reverse().find((s) => s !== undefined && s < cursor);
      if (target === undefined) {
        setStep(dir > 0 ? last : 0);
        return;
      }
      const i = rawGraph.steps.indexOf(target);
      if (i >= 0) setStep(i);
    },
    [turnStarts, cursor, rawGraph.steps, last],
  );

  // Keyboard shortcuts (see SHORTCUTS).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.isContentEditable || ["TEXTAREA", "SELECT"].includes(t.tagName) ||
        (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range"));
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const onControl = t && (["BUTTON", "A", "SUMMARY"].includes(t.tagName) || t.getAttribute("role") === "button");
      const range = t?.tagName === "INPUT";
      switch (e.key) {
        case "f":
        case "F":
          e.preventDefault();
          void toggleFullscreen();
          break;
        case "Escape":
          if (help) setHelp(false);
          else if (picked) closePanel();
          else if (overlay) exitOverlay();
          break;
        case " ":
          if (onControl) return;
          e.preventDefault();
          if (playing) stopPlay();
          else startPlay();
          break;
        case "ArrowLeft":
        case "ArrowRight": {
          if (range && !e.shiftKey) return; // the slider handles plain arrows itself
          e.preventDefault();
          setPlaying(false);
          const dir = e.key === "ArrowRight" ? 1 : -1;
          if (e.shiftKey) stepToTurn(dir);
          else setStep((s) => Math.max(0, Math.min(last, s + dir)));
          break;
        }
        case "1":
        case "2":
        case "3":
        case "4":
          setSpeed(SPEEDS[Number(e.key) - 1]);
          break;
        case "c":
        case "C":
          setFollow((f) => !f);
          setFollowHint(false);
          setView("auto");
          break;
        case "w":
        case "W":
          if (!reducedMotion) setWow(!wowSetting);
          break;
        case "?":
          setHelp((h) => !h);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleFullscreen, exitOverlay, overlay, picked, help, playing, startPlay, stopPlay, stepToTurn, last, reducedMotion, setWow, wowSetting, closePanel]);

  // "graph ↑" in the timeline: show the step's node, expanded and selected.
  const eventNodes = rawGraph.eventNodes;
  useEffect(() => {
    const onShow = (e: Event) => {
      const nodeId = eventNodes?.[(e as CustomEvent<string>).detail];
      if (!nodeId) return;
      const node = rawGraph.nodes.find((n) => n.id === nodeId);
      if (node?.turn !== undefined) {
        const turn = node.turn;
        setCollapsed((c) => {
          if (!c.has(turn)) return c;
          const next = new Set(c);
          next.delete(turn);
          return next;
        });
      }
      setPlaying(false);
      setFollow(false);
      setView(undefined);
      setStep(last);
      returnFocus.current = nodeId;
      setPicked(nodeId);
      setCenterOn((c) => ({ id: nodeId, nonce: (c?.nonce ?? 0) + 1 }));
      fsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    window.addEventListener("show-in-graph", onShow);
    return () => window.removeEventListener("show-in-graph", onShow);
  }, [eventNodes, rawGraph.nodes, last, fsRef]);

  const jumpToTimeline = useCallback(
    async (eventId: string) => {
      if (isFull) await toggleFullscreen();
      setTimeout(() => {
        const el = document.getElementById(`ev-${eventId}`);
        if (!el) return;
        el.closest("[data-timeline-filter]")?.setAttribute("data-timeline-filter", "all");
        el.querySelector("details")?.setAttribute("open", "");
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        el.classList.add("bg-violet-500/10");
        setTimeout(() => el.classList.remove("bg-violet-500/10"), 2000);
      }, 80);
    },
    [isFull, toggleFullscreen],
  );

  const edges: Edge[] = useMemo(() => {
    const visible = new Set(nodes.filter((n) => n.data.visible).map((n) => n.id));
    const active = new Set(nodes.filter((n) => n.data.active).map((n) => n.id));
    return graph.edges
      .filter((e) => e.appearAt <= cursor && visible.has(e.source) && visible.has(e.target))
      .map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        animated: active.has(e.target),
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: active.has(e.target) ? "#a78bfa" : "#52525b" },
        style: {
          stroke: active.has(e.target) ? "#a78bfa" : e.kind === "read" ? "#52525b" : "#3f3f46",
          strokeWidth: active.has(e.target) ? 2 : 1.25,
          // Reads are dashed, changes solid.
          ...(e.kind === "read" && { strokeDasharray: "4 4" }),
        },
      }));
  }, [graph.edges, nodes, cursor]);

  const particleEdges: ParticleEdge[] = useMemo(() => {
    if (!wow) return [];
    const byId = new Map(nodes.map((n) => [n.id, n.data]));
    return edges.map((e) => {
      const target = byId.get(e.target);
      return {
        id: e.id,
        weight: 1 + Math.log2(1 + (target?.count ?? 0)),
        active: !!target?.active,
        color: GLOW_COLOR[target?.kind ?? "agent"],
      };
    });
  }, [wow, nodes, edges]);

  if (!rawGraph.nodes.length) return <p className="text-sm text-zinc-400">No activity yet.</p>;

  return (
    <NodeActions value={actions}>
    <div
      ref={fsRef}
      className={`flex scroll-mt-4 flex-col overflow-hidden bg-zinc-950 ${
        isFull ? "h-full w-full" : `rounded-xl border border-zinc-800 ${fill ? "min-h-0 flex-1" : ""}`
      } ${overlay ? "fixed inset-0 z-50 h-screen w-screen" : ""}`}
    >
      <div ref={areaRef} className={`flex flex-col ${isFull || fill ? "min-h-0 flex-1" : "h-[540px]"}`}>
      {isLong && (
        <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-zinc-800 px-3" role="group" aria-label="Graph view">
          {(["latest", "all"] as const).map((v) => (
            <button
              key={v}
              onClick={() => {
                setFollow(false);
                setView(v);
              }}
              aria-pressed={!follow && shown === v}
              className={ctl(!follow && shown === v)}
            >
              {v === "all" ? "Whole session" : replaying ? "Current turn" : "Latest turns"}
            </button>
          ))}
        </div>
      )}
      <div ref={boxRef} className="relative min-h-0 flex-1">
        <ReactFlow<FlowRFNode, Edge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          minZoom={0.1}
          // Embedded: the wheel scrolls the page; pinch or ⌘/Ctrl+wheel zooms.
          panOnScroll={isFull}
          zoomOnScroll={isFull}
          preventScrolling={isFull}
          onMoveStart={(e) => {
            if (!e) return; // programmatic
            if (follow && playing) setFollowHint(true);
            setFollow(false);
            setView(undefined);
          }}
          forceColorMode="dark"
          nodesConnectable={false}
          nodesFocusable={false}
          onNodeClick={(_, n) => actions.pick(n.data)}
          onPaneClick={() => setPicked(undefined)}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#27272a" />
          <Controls
            showInteractive={false}
            fitViewOptions={{ padding: 0.08, maxZoom: 1 }}
            onZoomIn={() => setView(undefined)}
            onZoomOut={() => setView(undefined)}
            onFitView={() => setView("all")}
          />
          {isFull && (
            <MiniMap
              position="bottom-right"
              pannable
              zoomable
              bgColor="#09090b"
              maskColor="rgba(9,9,11,0.7)"
              nodeColor={(n) => GLOW_COLOR[(n.data as NodeData).kind]}
              nodeStrokeWidth={0}
              style={{ width: 150, height: 100, borderRadius: 8, border: "1px solid #27272a", marginBottom: 28 }}
            />
          )}
          <Camera target={focus} follow={follow} fullscreen={isFull} view={viewport} center={centerTarget} box={boxRef} />
          {wow && <ParticleLayer edges={particleEdges} />}
        </ReactFlow>
        {followHint && !follow && (
          <button
            onClick={() => {
              setFollow(true);
              setFollowHint(false);
            }}
            className="absolute left-1/2 top-3 z-10 -translate-x-1/2 rounded-full border border-zinc-700 bg-zinc-900/90 px-3 py-1 text-xs text-zinc-200 backdrop-blur hover:bg-zinc-800"
          >
            Camera free · press <kbd className="font-mono text-zinc-50">C</kbd> to follow again
          </button>
        )}
        {picked && <NodeDetailPanel sessionId={sessionId} nodeId={picked} onClose={closePanel} onJump={jumpToTimeline} />}
        {help && <HelpPopover onClose={() => setHelp(false)} />}
      </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-zinc-800 px-4 py-2.5">
        <button
          onClick={() => (playing ? stopPlay() : startPlay())}
          className="min-h-7 rounded-md bg-violet-500/20 px-3 text-xs font-semibold text-violet-100 hover:bg-violet-500/30"
          title="Agent Replay: play / pause (Space)"
        >
          {playing ? "❚❚ Pause" : step >= last ? "▶ Replay" : "▶ Resume"}
        </button>
        <input
          type="range"
          min={0}
          max={last}
          value={step}
          onChange={(e) => {
            setPlaying(false);
            setStep(Number(e.target.value));
          }}
          className="w-24 min-w-24 flex-1 accent-violet-500"
          aria-label="Replay position"
          aria-valuetext={`Step ${step + 1} of ${last + 1}, ${formatClock(cursor)}`}
        />
        <span className="whitespace-nowrap font-mono text-xs tabular-nums text-zinc-300">
          {formatClock(cursor)} <span className="text-zinc-500">/</span> {formatClock(rawGraph.durationMs)}
          <span className="ml-2 text-zinc-400">
            step {step + 1}/{last + 1}
          </span>
        </span>
        <div className="flex items-center gap-0.5" role="group" aria-label="Replay speed">
          {SPEEDS.map((s, i) => (
            <button key={s} onClick={() => setSpeed(s)} aria-pressed={s === speed} className={`${ctl(s === speed)} font-mono`} title={`Speed ${s}× (${i + 1})`}>
              {s}×
            </button>
          ))}
        </div>
        <span className="h-4 w-px bg-zinc-800" aria-hidden />
        {rawGraph.turns > 1 && !replaying && (
          <button
            onClick={() => {
              setView("auto");
              setCollapsed((c) => (c.size >= rawGraph.turns ? new Set() : new Set(Array.from({ length: rawGraph.turns }, (_, i) => i))));
            }}
            className={ctl(false)}
          >
            {collapsed.size >= rawGraph.turns ? "⊞ Expand turns" : "⊟ Collapse turns"}
          </button>
        )}
        <button
          onClick={() => {
            setFollow((f) => !f);
            setFollowHint(false);
            setView("auto");
          }}
          aria-pressed={follow}
          className={ctl(follow)}
          title="Camera follows the activity (C)"
        >
          ◎ Follow
        </button>
        <button
          onClick={() => setWow(!wowSetting)}
          disabled={reducedMotion}
          aria-pressed={wowSetting}
          className={`${ctl(wowSetting)} disabled:opacity-40`}
          title={reducedMotion ? "Off: your system prefers reduced motion" : "Pulse effects: particles and pulse while playing and in fullscreen (W)"}
        >
          ✦ Pulse
        </button>
        <button
          onClick={() => void toggleFullscreen()}
          aria-pressed={isFull}
          className={ctl(isFull)}
          title={isFull ? "Leave fullscreen (F / Esc)" : "Fullscreen (F)"}
        >
          {isFull ? "⤡ Exit" : "⤢ Fullscreen"}
        </button>
        <button onClick={() => setHelp((h) => !h)} aria-pressed={help} aria-label="Legend and shortcuts" className={`${ctl(help)} w-7`} title="Legend and shortcuts (?)">
          ?
        </button>
      </div>
    </div>
    </NodeActions>
  );
}
