import { describe, expect, it } from "vitest";
import type { SessionEvent } from "@/lib/schema";
import { subagentNames } from "@/lib/subagent-names";

const base = { sessionId: "s", source: "claude-code" } as const;
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();

describe("subagentNames", () => {
  it("names subagent events after the subagent that started them", () => {
    const events = [
      { ...base, id: "1", kind: "subagent", toolUseId: "t1", subagentType: "explore", timestamp: at(1) },
      { ...base, id: "2", kind: "subagent", toolUseId: "t2", subagentType: "code-reviewer", timestamp: at(2) },
      { ...base, id: "3", kind: "assistant_message", text: "a", agentId: "ag1", timestamp: at(3) },
      { ...base, id: "4", kind: "assistant_message", text: "b", agentId: "ag2", timestamp: at(4) },
      { ...base, id: "5", kind: "assistant_message", text: "c", agentId: "ag1", timestamp: at(5) },
    ] as SessionEvent[];
    expect(Object.fromEntries(subagentNames(events))).toEqual({
      ag1: { name: "explore", startEventId: "1" },
      ag2: { name: "code-reviewer", startEventId: "2" },
    });
  });
});
