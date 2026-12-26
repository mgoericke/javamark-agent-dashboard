import { localRequest } from "@/lib/local-request";
import { sandboxStatus } from "@/lib/sandbox-status";

export async function GET(request: Request) {
  if (!localRequest(request)) return new Response(null, { status: 403 });
  return Response.json(await sandboxStatus(), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
