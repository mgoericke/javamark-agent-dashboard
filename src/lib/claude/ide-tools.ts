/**
 * File tools of IDE MCP servers, so changes made through them show up like
 * Claude Code's own Edit/Write. Covers the JetBrains IDE MCP server (IntelliJ
 * IDEA, PyCharm, ...; current tools and the older plugin's), which Claude Code
 * calls as `mcp__<server>__<tool>`, whatever the server was named.
 * Paths are relative to the project (`pathInProject`), resolved against the
 * tool's `projectPath` or the session's working directory.
 */
import type { FileOperation } from "../schema";

export interface IdeFileChange {
  path: string;
  operation: FileOperation;
  diff?: string;
  linesAdded?: number;
  linesRemoved?: number;
}

/** `mcp__jetbrains__replace_text_in_file` → `replace_text_in_file`; undefined for non-MCP tools. */
export function mcpToolName(name: string): string | undefined {
  if (!name.startsWith("mcp__")) return undefined;
  return name.split("__").at(-1);
}

const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined);

function resolve(path: string, input: Record<string, unknown>, cwd?: string): string {
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) return path;
  const root = str(input.projectPath) ?? cwd;
  if (!root) return path;
  return `${root.replace(/[\\/]$/, "")}/${path.replace(/^\.\//, "")}`;
}

const lineCount = (s: string) => (s === "" ? 0 : s.replace(/\n$/, "").split("\n").length);
const prefixed = (s: string, p: string) => s.replace(/\n$/, "").split("\n").map((l) => p + l).join("\n");

/** Splits an apply_patch input (Codex style "*** Update File:" or unified diff) per file. */
export function parsePatch(patch: string, input: Record<string, unknown>, cwd?: string): IdeFileChange[] {
  const out: IdeFileChange[] = [];
  let cur: IdeFileChange | undefined;
  let body: string[] = [];
  const flush = () => {
    if (!cur) return;
    const hunks = body.filter((l) => !l.startsWith("***"));
    cur.linesAdded = hunks.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
    cur.linesRemoved = hunks.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
    if (hunks.some((l) => /^[+-]/.test(l))) cur.diff = hunks.join("\n");
    out.push(cur);
    cur = undefined;
    body = [];
  };
  for (const line of patch.split("\n")) {
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/))) {
      flush();
      const op = m[1] === "Add" ? "create" : m[1] === "Delete" ? "delete" : "edit";
      cur = { path: resolve(m[2].trim(), input, cwd), operation: op };
    } else if ((m = line.match(/^\*\*\* Move to: (.+)$/)) && cur) {
      cur.path = resolve(m[1].trim(), input, cwd);
    } else if ((m = line.match(/^\+\+\+ (?:b\/)?(.+)$/)) && !cur?.diff && body.at(-1)?.startsWith("---")) {
      // Unified diff: "--- a/x" then "+++ b/x" starts a file.
      const from = body.pop()!;
      flush();
      const target = m[1].trim();
      if (target === "/dev/null") {
        cur = { path: resolve(from.replace(/^--- (?:a\/)?/, "").trim(), input, cwd), operation: "delete" };
      } else {
        cur = { path: resolve(target, input, cwd), operation: from.includes("/dev/null") ? "create" : "edit" };
      }
    } else if (line.startsWith("*** End Patch") || line.startsWith("*** Begin Patch")) {
      continue;
    } else {
      body.push(line);
    }
  }
  flush();
  return out;
}

/** File changes made by an IDE MCP tool call; empty for any other tool. */
export function ideFileChanges(name: string, input: unknown, cwd?: string): IdeFileChange[] {
  const tool = mcpToolName(name);
  if (!tool || !input || typeof input !== "object") return [];
  const i = input as Record<string, unknown>;
  const path = str(i.pathInProject) ?? str(i.path) ?? str(i.filePath) ?? str(i.file_path);
  switch (tool) {
    case "apply_patch": {
      const patch = str(i.input) ?? str(i.patch);
      return patch ? parsePatch(patch, i, cwd) : [];
    }
    case "replace_text_in_file":
    case "replace_specific_text": {
      if (!path) return [];
      const oldText = typeof i.oldText === "string" ? i.oldText : "";
      const newText = typeof i.newText === "string" ? i.newText : "";
      return [
        {
          path: resolve(path, i, cwd),
          operation: "edit",
          diff: [oldText && prefixed(oldText, "-"), newText && prefixed(newText, "+")].filter(Boolean).join("\n") || undefined,
          linesAdded: lineCount(newText),
          linesRemoved: lineCount(oldText),
        },
      ];
    }
    case "replace_file_text_by_path":
    case "create_new_file":
    case "create_new_file_with_text": {
      if (!path) return [];
      const text = typeof i.text === "string" ? i.text : undefined;
      const create = tool !== "replace_file_text_by_path";
      return [
        {
          path: resolve(path, i, cwd),
          operation: create && i.overwrite !== true ? "create" : "write",
          ...(text !== undefined && create && { linesAdded: lineCount(text), linesRemoved: 0 }),
        },
      ];
    }
    case "reformat_file":
      return path ? [{ path: resolve(path, i, cwd), operation: "edit" }] : [];
    default:
      return [];
  }
}

/** The file an IDE MCP tool read, if any. */
export function ideReadPath(name: string, input: unknown, cwd?: string): string | undefined {
  const tool = mcpToolName(name);
  if (!tool || !input || typeof input !== "object") return undefined;
  if (tool !== "read_file" && tool !== "get_file_text_by_path") return undefined;
  const i = input as Record<string, unknown>;
  const path = str(i.file_path) ?? str(i.pathInProject) ?? str(i.path);
  return path ? resolve(path, i, cwd) : undefined;
}
