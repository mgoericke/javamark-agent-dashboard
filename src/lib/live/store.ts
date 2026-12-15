/**
 * Live hook events: normalized, persisted in SQLite and broadcast on the bus.
 */
import type { SessionEvent, ToolCallEvent } from "../schema";
import { publish } from "./bus";
import { openLiveDb, type LiveDb } from "./db";
import { hookPayloadToEvent, shellChangeEvents, type HookPayload } from "./hooks";

const g = globalThis as typeof globalThis & { __agentReplayDb?: LiveDb; __agentReplaySeq?: number };
// Kept on globalThis to survive dev hot reloads; reopened if it predates a newer LiveDb shape.
const db = (): LiveDb => {
  if (typeof g.__agentReplayDb?.indexGet !== "function") g.__agentReplayDb = openLiveDb();
  return g.__agentReplayDb;
};

export function ingestHook(payload: HookPayload, now = new Date()): SessionEvent | undefined {
  g.__agentReplaySeq = (g.__agentReplaySeq ?? 0) + 1;
  const ev = hookPayloadToEvent(payload, now.toISOString(), `${now.getTime()}-${g.__agentReplaySeq}`);
  if (!ev) return undefined;

  let stored: SessionEvent = ev;
  // A PostToolUse completes the matching PreToolUse instead of adding a second entry.
  if (ev.kind === "tool_call" && ev.completedAt) {
    const pending = db().find(ev.sessionId, ev.id);
    if (pending?.kind === "tool_call") {
      stored = {
        ...pending,
        output: ev.output,
        isError: ev.isError,
        completedAt: ev.completedAt,
        durationMs: Date.parse(ev.completedAt) - Date.parse(pending.timestamp),
      } satisfies ToolCallEvent;
    }
  }
  // Files a Bash call changed, captured with git by the plugin's hook.
  for (const change of shellChangeEvents(payload, ev.timestamp)) {
    publish({ type: "live", seq: db().upsert(change), event: change });
  }
  const seq = db().upsert(stored);
  publish({ type: "live", seq, event: stored });
  return stored;
}

export function liveEvents(sessionId?: string, sinceSeq?: number) {
  return db().list({ sessionId, sinceSeq });
}

export const liveActivity = () => db().lastActivity();

/** Summary cache for the session list (lives in the same SQLite file). */
export const summaryIndex = {
  get: (file: string, fingerprint: string) => db().indexGet(file, fingerprint),
  put: (file: string, fingerprint: string, json: string) => db().indexPut(file, fingerprint, json),
};

export function clearLiveEvents() {
  db().clear();
}
