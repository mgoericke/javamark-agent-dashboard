import { beforeEach, describe, expect, it, vi } from "vitest";
import { subscribe, type BusMessage } from "@/lib/live/bus";
import { clearLiveEvents, ingestHook, liveActivity, liveEvents } from "@/lib/live/store";

const events = (sessionId?: string) => liveEvents(sessionId).map((r) => r.event);

describe("live hook events", () => {
  beforeEach(() => clearLiveEvents());

  it("rejects payloads without session id or event name", () => {
    expect(ingestHook({ hook_event_name: "Stop" })).toBeUndefined();
    expect(ingestHook({ session_id: "s" })).toBeUndefined();
  });

  it("merges PostToolUse into the matching PreToolUse and persists it", () => {
    const base = { session_id: "s1", tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "ls" } };
    ingestHook({ ...base, hook_event_name: "PreToolUse" }, new Date("2026-01-01T00:00:00Z"));
    ingestHook(
      { ...base, hook_event_name: "PostToolUse", tool_response: { stdout: "a" } },
      new Date("2026-01-01T00:00:02Z"),
    );
    expect(events("s1")).toEqual([
      expect.objectContaining({ kind: "tool_call", name: "Bash", durationMs: 2000, isError: false, origin: "hook" }),
    ]);
    expect(liveActivity().get("s1")).toBe("2026-01-01T00:00:02.000Z");
  });

  it("returns only events after a given sequence number", () => {
    ingestHook({ session_id: "a", hook_event_name: "UserPromptSubmit", prompt: "one" });
    const [first] = liveEvents("a");
    ingestHook({ session_id: "a", hook_event_name: "UserPromptSubmit", prompt: "two" });
    expect(liveEvents("a", first.seq).map((r) => r.event)).toEqual([
      expect.objectContaining({ text: "two" }),
    ]);
  });

  it("maps prompts and other hooks, and filters by session", () => {
    ingestHook({ session_id: "a", hook_event_name: "UserPromptSubmit", prompt: "hi" });
    ingestHook({ session_id: "b", hook_event_name: "Notification", message: "waiting" });
    expect(events("a")).toEqual([expect.objectContaining({ kind: "user_prompt", text: "hi" })]);
    expect(events("b")).toEqual([
      expect.objectContaining({ kind: "system", subtype: "hook:Notification", text: "waiting" }),
    ]);
    expect(events()).toHaveLength(2);
  });

  it("broadcasts ingested events on the bus", () => {
    const got: BusMessage[] = [];
    const off = subscribe((m) => got.push(m));
    ingestHook({ session_id: "c", hook_event_name: "Stop" });
    off();
    expect(got).toEqual([expect.objectContaining({ type: "live", event: expect.objectContaining({ sessionId: "c" }) })]);
  });
});

it("announces the first rollout when the dashboard started with no sessions", async () => {
  vi.useFakeTimers();
  const got: BusMessage[] = [];
  const poll = vi.fn().mockResolvedValueOnce(new Map()).mockResolvedValue(new Map([["codex-demo", "1:123"]]));
  const off = subscribe((m) => got.push(m), poll);
  try {
    await vi.advanceTimersByTimeAsync(3000);
    expect(got).toEqual([{ type: "session-updated", sessionId: "codex-demo" }]);
  } finally {
    off();
    vi.useRealTimers();
  }
});
