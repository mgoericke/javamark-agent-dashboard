import { integrations } from "@/lib/integrations";

export async function GET(request: Request) {
  const host = request.headers.get("host") ?? "";
  const site = request.headers.get("sec-fetch-site");
  if (
    !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) ||
    (site && site !== "same-origin" && site !== "none")
  ) {
    return new Response(null, { status: 403 });
  }
  return Response.json(await integrations(), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
