import { describe, expect, it } from "vitest";
import { groupFiles, toolInputSummary, toolName } from "@/lib/format";

describe("toolName", () => {
  it("puts the MCP tool first and keeps the server", () => {
    expect(toolName("mcp__idea__get_file_problems")).toEqual({ name: "get_file_problems", server: "idea" });
    expect(toolName("mcp__claude-in-chrome__tabs_context_mcp")).toEqual({ name: "tabs_context_mcp", server: "claude-in-chrome" });
  });
  it("cuts connector ids to their first block", () => {
    expect(toolName("mcp__94e13937-fd10-4615-aafe-e520afae1e0c__get_thread")).toEqual({ name: "get_thread", server: "94e13937" });
  });
  it("leaves other tools alone", () => {
    expect(toolName("Bash")).toEqual({ name: "Bash" });
  });
});

describe("groupFiles", () => {
  it("lists project files relative to the project", () => {
    expect(groupFiles(["/Users/a/app/src/x.ts", "/Users/a/app/README.md"], "/Users/a/app")).toEqual([
      {
        root: undefined,
        dirs: [
          [".", [{ name: "README.md", full: "/Users/a/app/README.md" }]],
          ["src", [{ name: "x.ts", full: "/Users/a/app/src/x.ts" }]],
        ],
      },
    ]);
  });
  it("names the shared folder of files outside the project once", () => {
    const [group] = groupFiles(["/Users/a/p/ai/other/src/x.ts", "/Users/a/p/ai/other/tests/y.ts"], "/Users/a/app");
    expect(group.root).toBe("~/p/ai/other");
    expect(group.dirs.map(([d]) => d)).toEqual(["src", "tests"]);
  });
  it("handles a file directly below the root", () => {
    expect(groupFiles(["/x.txt"], "/Users/a/app")).toEqual([{ root: "/", dirs: [[".", [{ name: "x.txt", full: "/x.txt" }]]] }]);
  });
});

describe("toolInputSummary", () => {
  it("shows the file path for OpenCode's camelCase input", () => {
    expect(toolInputSummary({ filePath: "/p/src/a.ts", oldString: "x", newString: "y" })).toBe("/p/src/a.ts");
  });
  it("prefers the search pattern over the search folder", () => {
    expect(toolInputSummary({ pattern: "TODO", path: "/p/src" })).toBe("TODO");
  });
});
