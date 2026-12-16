import type { SessionEvent } from "./schema";

export type Turn = { id: string; models: string[] };

export function modelTrail(events: SessionEvent[]): Turn[] {
  const turns: Turn[] = [];
  for (const e of events) {
    if (e.agentId) continue;
    if (e.kind === "user_prompt") turns.push({ id: e.id, models: [] });
    const turn = turns.at(-1);
    if (turn && (e.kind === "assistant_message" || e.kind === "token_usage") && e.model && turn.models.at(-1) !== e.model) {
      turn.models.push(e.model);
    }
  }
  return turns;
}

export function readReasons(text: string, sessionId: string, turns: Turn[]) {
  const reasons = new Map<string, string>();
  const ids = new Set(turns.map(t => t.id));
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row?.event !== "routing.decision" || row.version !== 1 || row.sessionId !== sessionId || !ids.has(row.messageId)) continue;
      if (typeof row.reason !== "string" || !/^[a-z_]{1,48}$/.test(row.reason)) continue;
      reasons.set(row.messageId, row.reason.replaceAll("_", " "));
    } catch {
      // Ignore incomplete lines in a live export.
    }
  }
  return reasons;
}
