/**
 * Full text of one capped field:
 *   GET /api/sessions/<id>/text?event=<eventId>&field=output|input|text|prompt[&agent=<agentId>]
 *     &offset=0&length=262144   → { text, offset, total, done }   (a chunk)
 *     &download=1               → the whole field as a text file
 *     &raw=1                    → the raw transcript line (for lines too large to parse)
 */
import { maskStream, maskText, maskTextChunks, textStream } from "@/lib/secrets";
import { isValidRequest, loadFullText, rawLineStream, type FullTextRequest } from "@/lib/claude/fulltext";

const MAX_CHUNK = 1024 * 1024;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const q = new URL(req.url).searchParams;
  const request: Partial<FullTextRequest> = {
    sessionId: id,
    eventId: q.get("event") ?? undefined,
    field: (q.get("field") ?? undefined) as FullTextRequest["field"],
    agentId: q.get("agent") ?? undefined,
  };
  if (!isValidRequest(request)) return Response.json({ error: "invalid request" }, { status: 400 });

  const r = await loadFullText(request);
  if (r.status === "not_found") return Response.json({ error: "not found in transcript" }, { status: 404 });
  const name = `${request.eventId.replace(/[^A-Za-z0-9_-]/g, "_")}-${request.field}`;

  if (r.status === "oversized") {
    if (q.get("raw") === "1") {
      return new Response(maskStream(rawLineStream(r.file, r.offset, r.bytes)), {
        headers: {
          "content-type": "application/x-ndjson",
          "content-disposition": `attachment; filename="${name}.jsonl"`,
        },
      });
    }
    return Response.json({ oversized: true, bytes: r.bytes });
  }

  const full = r.status === "stream" ? maskTextChunks(r.chunks) : maskText(r.text);
  if (q.get("download") === "1") {
    const body = typeof full === "string" ? full : textStream(full);
    return new Response(body, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": `attachment; filename="${name}.txt"`,
      },
    });
  }
  const offset = Math.max(0, Number(q.get("offset")) || 0);
  const length = Math.min(MAX_CHUNK, Math.max(1, Number(q.get("length")) || 256 * 1024));
  // Offsets and totals count displayed characters. Keep only the requested page.
  let text = "";
  let total = 0;
  for await (const part of typeof full === "string" ? [full] : full) {
    req.signal.throwIfAborted();
    if (total < offset + length && total + part.length > offset) {
      text += part.slice(Math.max(0, offset - total), offset + length - total);
    }
    total += part.length;
  }
  return Response.json({ text, offset, total, done: offset + length >= total });
}
