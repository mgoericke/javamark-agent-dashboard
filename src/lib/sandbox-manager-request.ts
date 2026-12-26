import type { IncomingHttpHeaders } from "node:http";

export const MANAGER_HEADER = "x-agent-dashboard";

/**
 * Only the dashboard's own page may manage sandboxes. The Host check stops DNS
 * rebinding; the custom header forces a preflight, which other sites fail.
 * Any local program can send these headers, so the route also checks the client process.
 */
export function fromDashboard(method: string, headers: IncomingHttpHeaders, port: number | undefined) {
  const host = headers.host ?? "";
  if (!port || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) return false;
  if (headers["sec-fetch-site"] !== "same-origin" || headers[MANAGER_HEADER] !== "sandboxes") return false;
  return method === "GET" || headers.origin === `http://${host}`;
}
