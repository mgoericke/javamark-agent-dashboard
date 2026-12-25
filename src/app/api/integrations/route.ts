import { localRequest } from "@/lib/local-request";
import { integrations } from "@/lib/integrations";

export async function GET(request: Request) {
  if (!localRequest(request)) {
    return new Response(null, { status: 403 });
  }
  return Response.json(await integrations(), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
