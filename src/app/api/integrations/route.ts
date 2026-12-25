import { connection } from "next/server";
import { integrations } from "@/lib/integrations";

export async function GET() {
  await connection();
  return Response.json(await integrations(), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
