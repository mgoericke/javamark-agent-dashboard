import type { SessionEvent } from "./schema";

/**
 * Subagent events carry only an id; name them after the subagent that started them
 * (same rule as the graph: the earliest subagent started before the first event).
 */
export function subagentNames(events: SessionEvent[]): Map<string, string> {
  const names = new Map<string, string>();
  const open: { at: number; name: string }[] = [];
  for (const e of events) {
    const at = Date.parse(e.timestamp);
    if (e.kind === "subagent" && !e.agentId) open.push({ at, name: e.subagentType ?? "subagent" });
    else if (e.agentId && !names.has(e.agentId)) {
      const i = Math.max(0, open.findIndex((s) => s.at <= at));
      const sub = open.splice(i, 1)[0];
      if (sub) names.set(e.agentId, sub.name);
    }
  }
  return names;
}
