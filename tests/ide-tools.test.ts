import { describe, expect, it } from "vitest";
import { ideFileChanges, ideReadPath, parsePatch } from "@/lib/claude/ide-tools";
import { parseTranscript } from "@/lib/claude/parser";
import { buildFlowGraph } from "@/lib/graph";

const CWD = "/home/dev/shop";

describe("ideFileChanges (JetBrains MCP server)", () => {
  it("reads replace_text_in_file as an edit with a diff", () => {
    const [c] = ideFileChanges("mcp__idea__replace_text_in_file", {
      pathInProject: "src/test/java/PriceTest.java",
      oldText: "assertEquals(10.71, total);",
      newText: "assertEquals(10.9, total);",
    }, CWD);
    expect(c).toMatchObject({ path: `${CWD}/src/test/java/PriceTest.java`, operation: "edit", linesAdded: 1, linesRemoved: 1 });
    expect(c.diff).toBe("-assertEquals(10.71, total);\n+assertEquals(10.9, total);");
  });

  it("reads create_new_file, prefers projectPath, ignores other MCP tools", () => {
    expect(ideFileChanges("mcp__jetbrains__create_new_file", { pathInProject: "A.java", text: "a\nb\n", projectPath: "/p" })).toEqual([
      { path: "/p/A.java", operation: "create", linesAdded: 2, linesRemoved: 0 },
    ]);
    expect(ideFileChanges("mcp__idea__create_new_file", { pathInProject: "A.java", text: "x", overwrite: true }, CWD)[0].operation).toBe("write");
    expect(ideFileChanges("mcp__idea__get_file_text_by_path", { pathInProject: "A.java" }, CWD)).toEqual([]);
    expect(ideFileChanges("Edit", { file_path: "/x" }, CWD)).toEqual([]);
  });

  it("splits apply_patch per file (Codex style and unified diff)", () => {
    const codex = parsePatch(
      "*** Begin Patch\n*** Update File: src/A.java\n@@\n-int a = 1;\n+int a = 2;\n*** Add File: src/B.java\n+class B {}\n*** Delete File: src/C.java\n*** End Patch",
      {},
      CWD,
    );
    expect(codex.map((c) => [c.path, c.operation, c.linesAdded, c.linesRemoved])).toEqual([
      [`${CWD}/src/A.java`, "edit", 1, 1],
      [`${CWD}/src/B.java`, "create", 1, 0],
      [`${CWD}/src/C.java`, "delete", 0, 0],
    ]);
    const unified = parsePatch("--- a/src/A.java\n+++ b/src/A.java\n@@ -1 +1 @@\n-x\n+y\n", {}, CWD);
    expect(unified).toMatchObject([{ path: `${CWD}/src/A.java`, operation: "edit", linesAdded: 1, linesRemoved: 1 }]);
  });

  it("finds files read through the IDE", () => {
    expect(ideReadPath("mcp__idea__read_file", { file_path: "src/A.java" }, CWD)).toBe(`${CWD}/src/A.java`);
    expect(ideReadPath("mcp__idea__get_file_text_by_path", { pathInProject: "/abs/B.java" }, CWD)).toBe("/abs/B.java");
    expect(ideReadPath("mcp__idea__list_directory_tree", { path: "src" }, CWD)).toBeUndefined();
  });
});

describe("Claude Code transcript with IntelliJ MCP edits", () => {
  const line = (o: object) => JSON.stringify({ sessionId: "s", cwd: CWD, isSidechain: false, ...o });
  const transcript = [
    line({ type: "user", uuid: "u1", timestamp: "2026-01-01T10:00:00.000Z", message: { role: "user", content: "fix the test" } }),
    line({
      type: "assistant", uuid: "a1", timestamp: "2026-01-01T10:00:01.000Z",
      message: { id: "m1", role: "assistant", model: "m", content: [
        { type: "tool_use", id: "t1", name: "mcp__idea__read_file", input: { file_path: "src/test/java/PriceTest.java" } },
      ] },
    }),
    line({ type: "user", uuid: "u2", timestamp: "2026-01-01T10:00:02.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "class PriceTest {}" }] } }),
    line({
      type: "assistant", uuid: "a2", timestamp: "2026-01-01T10:00:03.000Z",
      message: { id: "m2", role: "assistant", model: "m", content: [
        { type: "tool_use", id: "t2", name: "mcp__idea__replace_text_in_file", input: { pathInProject: "src/test/java/PriceTest.java", oldText: "a", newText: "b" } },
      ] },
    }),
    line({ type: "user", uuid: "u3", timestamp: "2026-01-01T10:00:04.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "ok" }] } }),
  ].join("\n");

  it("creates file changes and file nodes", () => {
    const { events } = parseTranscript(transcript);
    const changes = events.filter((e) => e.kind === "file_change");
    expect(changes).toMatchObject([{ path: `${CWD}/src/test/java/PriceTest.java`, operation: "edit", toolUseId: "t2" }]);
    const g = buildFlowGraph(events, CWD);
    const file = g.nodes.find((n) => n.id === `file:${CWD}/src/test/java/PriceTest.java`);
    expect(file?.changedAt).toBeDefined();
    expect(g.edges.filter((e) => e.target === file?.id).map((e) => e.kind ?? "change").sort()).toEqual(["change", "read"]);
  });
});
