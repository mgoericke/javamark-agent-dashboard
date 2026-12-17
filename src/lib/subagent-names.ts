import type { SessionEvent } from "./schema";

export interface SubagentRef {
  name: string;
  /** Id of the parent's subagent event, which the flow graph knows as the subagent node. */
  startEventId: string;
}

/**
 * Subagent events carry only an id; name them after the subagent that started them
 * (same rule as the graph: the earliest subagent started before the first event).
 */
export function subagentNames(events: SessionEvent[]): Map<string, SubagentRef> {
  const names = new Map<string, SubagentRef>();
  const open: { at: number; ref: SubagentRef }[] = [];
  for (const e of events) {
    const at = Date.parse(e.timestamp);
    if (e.kind === "subagent" && !e.agentId) open.push({ at, ref: { name: e.subagentType ?? "subagent", startEventId: e.id } });
    else if (e.agentId && !names.has(e.agentId)) {
      const i = Math.max(0, open.findIndex((s) => s.at <= at));
      const sub = open.splice(i, 1)[0];
      if (sub) names.set(e.agentId, sub.ref);
    }
  }
  return names;
}
