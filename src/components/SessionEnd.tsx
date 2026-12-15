import type { SessionEnd, SessionEndStatus } from "@/lib/insights";

// Static class names: Tailwind cannot see dynamically built ones.
const TONE: Record<SessionEndStatus, { cls: string; icon: string }> = {
  running: { cls: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30", icon: "●" },
  completed: { cls: "bg-zinc-800 text-zinc-200 ring-zinc-700", icon: "✓" },
  interrupted: { cls: "bg-rose-500/15 text-rose-300 ring-rose-500/30", icon: "■" },
  error: { cls: "bg-red-500/15 text-red-300 ring-red-500/30", icon: "✕" },
  "cut-off": { cls: "bg-orange-500/15 text-orange-300 ring-orange-500/30", icon: "⋯" },
  unanswered: { cls: "bg-amber-500/15 text-amber-300 ring-amber-500/30", icon: "?" },
  unknown: { cls: "bg-zinc-800 text-zinc-400 ring-zinc-700", icon: "·" },
};

/** How a session ended (Agent Health). */
export function EndBadge({ end, withDetail = false }: { end: SessionEnd; withDetail?: boolean }) {
  const tone = TONE[end.status];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ring-1 ${tone.cls}`}
      title={end.detail ? `${end.label}: ${end.detail}` : end.label}
    >
      <span aria-hidden>{tone.icon}</span>
      {end.label}
      {withDetail && end.detail && <span className="font-normal opacity-80">· {end.detail}</span>}
    </span>
  );
}
