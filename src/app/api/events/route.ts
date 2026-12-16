import type { NextRequest } from "next/server";
import { ingestHook, liveEvents } from "@/lib/live/store";
import type { HookPayload } from "@/lib/live/hooks";
import { maskLiveEvent } from "@/lib/secrets";

/** Receives Claude Code hook payloads (see plugin/scripts/hook.mjs). */
export async function POST(req: NextRequest) {
  let payload: HookPayload;
  try {
    payload = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const event = ingestHook(payload);
  if (!event) {
    return Response.json({ error: "session_id and hook_event_name are required" }, { status: 400 });
  }
  return Response.json({ ok: true, event: maskLiveEvent(event) });
}

/** Lists persisted live events: ?sessionId=…&since=<seq> */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const since = Number(sp.get("since") ?? 0);
  const rows = liveEvents(sp.get("sessionId") ?? undefined, Number.isFinite(since) ? since : 0);
  return Response.json({ events: rows.map((r) => maskLiveEvent(r.event)), lastSeq: rows.at(-1)?.seq ?? since });
}
