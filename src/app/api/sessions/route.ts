import type { NextRequest } from "next/server";
import { sessionsFor } from "@/lib/claude/project-filter";

/**
 * Sessions, newest first. `?project=<path|name|all>` filters by project (default:
 * the `--project` flag), `&offset=&limit=` pages the result.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const { sessions, filter, projects, environment, environments } = await sessionsFor(q.get("project"), q.get("env"));
  const offset = Math.max(0, Number(q.get("offset")) || 0);
  const limit = Number(q.get("limit")) || undefined;
  const page = sessions.slice(offset, limit ? offset + Math.max(1, limit) : undefined);
  return Response.json({ sessions: page, total: sessions.length, offset, project: filter ?? null, projects, environment, environments });
}
