import type { NextRequest } from "next/server";
import { subscribe, type BusMessage } from "@/lib/live/bus";
import { maskLiveEvent } from "@/lib/secrets";
import { transcriptFingerprints } from "@/lib/claude/store";
import { defaultProject, sessionsFor } from "@/lib/claude/project-filter";
import { resolveProjectFilter } from "@/lib/projects";

/**
 * Server-Sent Events: `live` (new/updated hook event) and `session-updated`
 * (a transcript file changed). Optional ?sessionId= narrows `live` events;
 * ?project= (default: the `--project` flag, "all" for none) drops both kinds of
 * events for sessions of other projects, except the open session (?s=).
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const sessionId = q.get("sessionId") ?? undefined;
  const selected = q.get("s") ?? undefined;
  const project = q.get("project");
  const filter = resolveProjectFilter(project, defaultProject());
  let ids = new Set<string>();
  let known = new Set<string>();
  let refreshedAt = 0;
  let refreshing: Promise<void> | undefined;
  const refresh = async () => {
    const { all, sessions } = await sessionsFor(project);
    // A rollout's first turn can supply the cwd after a header-only poll.
    // Until then its next update still needs an immediate project check.
    known = new Set(all.filter((s) => s.cwd || s.projectDir).map((s) => s.id));
    ids = new Set(sessions.map((s) => s.id));
    refreshedAt = Date.now();
  };
  if (filter) await refresh();
  const inScope = async (id: string) => {
    if (!filter || id === selected || ids.has(id)) return true;
    // A new rollout may only trigger one update. Throttle rechecks of other
    // projects, but look up new IDs immediately and share the scan across a poll.
    if (!known.has(id) || Date.now() - refreshedAt > 5_000) {
      refreshing ??= refresh().finally(() => { refreshing = undefined; });
      await refreshing;
    }
    return ids.has(id);
  };
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = subscribe((raw: BusMessage) => {
        if (raw.type === "live" && sessionId && raw.event.sessionId !== sessionId) return;
        const msg: BusMessage = raw.type === "live" ? { ...raw, event: maskLiveEvent(raw.event) } : raw;
        const id = msg.type === "live" ? msg.event.sessionId : msg.sessionId;
        if (!filter || id === "@environments") return send(msg.type, msg);
        void inScope(id).then((ok) => ok && send(msg.type, msg), () => {});
      }, transcriptFingerprints);
      const ping = setInterval(() => send("ping", { t: Date.now() }), 15_000);
      send("hello", { t: Date.now() });
      cleanup = () => {
        clearInterval(ping);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      req.signal.addEventListener("abort", () => cleanup());
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
