import type { NextRequest } from "next/server";
import { subscribe, type BusMessage } from "@/lib/live/bus";
import { maskLiveEvent } from "@/lib/secrets";
import { transcriptFingerprints } from "@/lib/claude/store";
import { sessionsFor } from "@/lib/claude/project-filter";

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
  const { filter } = await sessionsFor(q.get("project"));
  // Ids of the filtered project's sessions; refreshed (at most every 5 s) when an unknown id shows up.
  let ids = new Set<string>();
  let refreshedAt = 0;
  const refresh = async () => {
    refreshedAt = Date.now();
    ids = new Set((await sessionsFor(q.get("project"))).sessions.map((s) => s.id));
  };
  if (filter) await refresh();
  const inScope = async (id: string) => {
    if (!filter || id === selected || ids.has(id)) return true;
    if (Date.now() - refreshedAt > 5_000) await refresh();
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
