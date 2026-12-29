import type { SessionEvent, SubagentEvent } from "./schema";

export interface SubagentRef {
  name: string;
  /** Id of the parent's subagent event, which the flow graph knows as the subagent node. */
  startEventId: string;
}

/** Only suppress a tool call when a subagent event actually represents it. */
export function subagentCalls(events: SessionEvent[]) {
  return new Set(events.filter((e) => e.kind === "subagent").map((e) => e.toolUseId));
}

/** Match explicit IDs first, then spawn order within the recorded parent. */
export function subagentStarts(events: SessionEvent[]) {
  const starts = new Map<string, SubagentEvent>();
  const open = new Map<string | undefined, SubagentEvent[]>();
  const failedSpawns = new Set<string>();
  for (const e of events) {
    if (e.kind === "subagent" && e.childId) starts.set(e.childId, e);
    if (e.kind === "tool_call" && e.name === "spawn_agent" && e.isError) failedSpawns.add(e.toolUseId);
  }
  for (const e of events) {
    if (e.agentId && !starts.has(e.agentId)) {
      const spawn = open.get(e.parentAgentId)?.shift();
      if (spawn) starts.set(e.agentId, spawn);
    }
    if (e.kind === "subagent" && !e.childId && !failedSpawns.has(e.toolUseId)) {
      // Only Codex carries parent thread IDs. Other sources share a single queue.
      const parent = e.source === "codex" ? e.agentId : undefined;
      const queue = open.get(parent);
      if (queue) queue.push(e);
      else open.set(parent, [e]);
    }
  }
  return starts;
}

export function subagentNames(events: SessionEvent[]): Map<string, SubagentRef> {
  const names = new Map<string, SubagentRef>();
  for (const [agentId, e] of subagentStarts(events)) {
    names.set(agentId, { name: e.subagentType ?? "subagent", startEventId: e.id });
  }
  return names;
}
