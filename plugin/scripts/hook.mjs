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
 * Around Bash calls it also records which files the command changed, with a git diff
 * (see shell-diff.mjs; turn off with AGENT_DASHBOARD_SHELL_DIFFS=0).
 * Plain JavaScript: runs on any Node >= 18 without a build step or dependencies.
 */
import { collectChanges, shellDiffsEnabled, takeSnapshot } from "./shell-diff.mjs";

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

const SHELL_TOOLS = new Set(["Bash"]);

async function send(body) {
  const res = await fetch(dashboardUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(1500),
  });
  return res.ok;
}

try {
  let body = await readStdin();
  if (body.trim()) {
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      payload = undefined;
    }
    const shell = payload && SHELL_TOOLS.has(payload.tool_name) && shellDiffsEnabled();
    const event = payload?.hook_event_name;
    if (shell && (event === "PostToolUse" || event === "PostToolUseFailure")) {
      try {
        const changes = collectChanges(payload);
        if (changes) body = JSON.stringify({ ...payload, agent_dashboard_shell_changes: changes });
      } catch {
        /* no diff this time */
      }
    }
    const ok = await send(body);
    // Snapshot only while a dashboard is listening: no git work when it is not running.
    if (ok && shell && event === "PreToolUse") {
      try {
        takeSnapshot(payload);
      } catch {
        /* not a git repository or git missing */
      }
    }
  }
} catch {
  /* dashboard not running: ignore */
}
process.exit(0);
