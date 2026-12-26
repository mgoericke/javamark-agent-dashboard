export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch("/api/sandbox-manager" + path, {
    method,
    cache: "no-store",
    headers: {
      "x-agent-dashboard": "sandboxes",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data;
}

export const message = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
