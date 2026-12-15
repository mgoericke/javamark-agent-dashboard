import type { NextRequest } from "next/server";
import { getSession } from "@/lib/claude/store";
import { sessionsFor } from "@/lib/claude/project-filter";
import { pulseOf, type PulseSession } from "@/lib/pulse";

/** Most sessions shown side by side on the Pulse screen. */
const MAX_SESSIONS = 6;

/**
 * Agent Pulse snapshot: the live sessions (newest activity first, at most `max`),
 * or the most recent session when nothing is live. `?s=<id>` pins one session,
 * `?project=` filters like the dashboard (default: the `--project` flag).
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const max = Math.min(MAX_SESSIONS, Math.max(1, Number(q.get("max")) || MAX_SESSIONS));
  const pinned = q.get("s") ?? undefined;
  const { sessions, filter } = await sessionsFor(q.get("project"));
  const ids = pinned ? [pinned] : sessions.filter((s) => s.live).slice(0, max).map((s) => s.id);
  if (!ids.length && sessions[0]) ids.push(sessions[0].id);
  const out: PulseSession[] = [];
  for (const id of ids) {
    const session = await getSession(id);
    if (session) out.push(pulseOf(session));
  }
  return Response.json({
    sessions: out,
    liveCount: sessions.filter((s) => s.live).length,
    total: sessions.length,
    project: filter ?? null,
    pinned: pinned ?? null,
    t: Date.now(),
  });
}
