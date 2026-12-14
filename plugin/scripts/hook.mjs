#!/usr/bin/env node
/**
 * Claude Code hook that forwards every hook payload to the javamark agent dashboard.
 *
 * Claude Code passes the hook payload as JSON on stdin. This script POSTs it to
 * AGENT_DASHBOARD_URL (default http://127.0.0.1:3737/api/events) and always exits 0,
 * so a stopped dashboard never blocks or slows down the agent (1.5 s timeout).
 *
 * The payload only ever goes to this machine: a URL whose host is not 127.0.0.1,
 * localhost or ::1 is ignored and the default is used instead.
 * Plain JavaScript: runs on any Node >= 18 without a build step or dependencies.
 */
const DEFAULT_URL = "http://127.0.0.1:3737/api/events";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function dashboardUrl() {
  const configured = process.env.AGENT_DASHBOARD_URL ?? process.env.AGENT_REPLAY_URL;
  if (!configured) return DEFAULT_URL;
  try {
    const url = new URL(configured);
    if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) return url.href;
  } catch {
    /* invalid URL: fall back to the default */
  }
  return DEFAULT_URL;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

try {
  const body = await readStdin();
  if (body.trim()) {
    await fetch(dashboardUrl(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(1500),
    });
  }
} catch {
  /* dashboard not running: ignore */
}
process.exit(0);
