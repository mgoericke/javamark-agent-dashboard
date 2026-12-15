import { describe, expect, it } from "vitest";
import { hookPayloadToEvent } from "@/lib/live/hooks";
import { fileChangesFromHooks } from "@/lib/claude/parser";
import type { SessionEvent } from "@/lib/schema";

const post = (id: string, tool_name: string, tool_input: unknown, tool_response: unknown, failed = false) =>
  hookPayloadToEvent(
    { hook_event_name: failed ? "PostToolUseFailure" : "PostToolUse", session_id: "s", tool_use_id: id, tool_name, tool_input, tool_response },
    "2026-01-01T10:00:00.000Z",
    id,
  )!;

describe("fileChangesFromHooks", () => {
  it("builds file changes from PostToolUse hooks (Edit with structuredPatch, Write, IntelliJ MCP)", () => {
    const events: SessionEvent[] = [
      post("e1", "Edit", { file_path: "/w/a.ts", old_string: "a", new_string: "b" }, {
        filePath: "/w/a.ts",
        structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }],
      }),
      post("w1", "Write", { file_path: "/w/new.ts", content: "x\ny" }, { type: "create", filePath: "/w/new.ts", content: "x\ny" }),
      post("i1", "mcp__idea__replace_text_in_file", { pathInProject: "src/T.java", oldText: "1", newText: "2" }, "ok"),
      post("f1", "Edit", { file_path: "/w/b.ts", old_string: "a", new_string: "b" }, "error", true),
      post("r1", "Read", { file_path: "/w/a.ts" }, { file: {} }),
    ];
    const changes = fileChangesFromHooks(events, "/w");
    expect(changes.map((c) => [c.toolUseId, c.path, c.operation, c.linesAdded, c.linesRemoved])).toEqual([
      ["e1", "/w/a.ts", "edit", 1, 1],
      ["w1", "/w/new.ts", "create", 2, 0],
      ["i1", "/w/src/T.java", "edit", 1, 1],
    ]);
    expect(changes[0].diff).toContain("@@ -1,1 +1,1 @@");
    expect(changes.every((c) => c.origin === "hook")).toBe(true);
  });

  it("falls back to the tool input when the response was cut, and skips calls that already have a change", () => {
    const edit = { ...post("e1", "Edit", { file_path: "/w/a.ts", old_string: "old", new_string: "new" }, {}), output: "{ … (truncated)" } as SessionEvent;
    expect(fileChangesFromHooks([edit])[0].diff).toBe("-old\n+new");
    const known: SessionEvent = { id: "e1:file", sessionId: "s", timestamp: "2026-01-01T10:00:00.000Z", source: "claude-code", kind: "file_change", toolUseId: "e1", path: "/w/a.ts", operation: "edit" };
    expect(fileChangesFromHooks([edit, known])).toEqual([]);
  });

  it("reads files changed by a Bash command", () => {
    const changes = fileChangesFromHooks([post("b1", "Bash", { command: "sed -i '' 's/a/b/' src/a.ts" }, { stdout: "" })], "/w");
    expect(changes).toMatchObject([{ id: "b1:file", path: "/w/src/a.ts", operation: "edit", via: "shell", origin: "hook" }]);
  });
});
