import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLines } from "../claude/lines";
import type { SubagentFile } from "../claude/store";
import { limits } from "../limits";

export function codexSessionsDir() {
  if (/^(0|false|off|no)$/i.test(process.env.AGENT_DASHBOARD_CODEX ?? "")) return;
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return process.env.CODEX_SESSIONS_DIR || path.join(home, "sessions");
}

export const isCodexSessionId = (id: string) => /^codex-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id);

export interface CodexTranscript {
  source: "codex";
  sessionId: string;
  file: string;
  mtimeMs: number;
  size: number;
  subs: SubagentFile[];
}

export async function findCodexTranscript(sessionId: string) {
  return (await listCodexTranscripts()).find((f) => f.sessionId === sessionId);
}

interface Header {
  id: string;
  parent?: string;
  stamp: string;
}

// Subagents live alongside regular sessions, even across day boundaries. Their
// parent is only in the first record. Avoid reopening every file on every poll.
const headers = new Map<string, Header>();

async function header(file: string, stamp: string): Promise<Header | undefined> {
  const cached = headers.get(file);
  if (cached?.stamp === stamp) return cached;
  for await (const line of readLines(file, limits().maxLineBytes, 0, 16384)) {
    if (line.oversized) break;
    const record = JSON.parse(line.text);
    if (record?.type !== "session_meta") break;
    const meta = record.payload;
    const id = meta?.id ?? meta?.session_id;
    if (typeof id !== "string" || !isCodexSessionId(`codex-${id}`)) break;
    const parent = meta.source?.subagent?.thread_spawn?.parent_thread_id;
    const result = { id, parent, stamp };
    headers.set(file, result);
    return result;
  }
}

/** Read only Codex rollout files in the sessions directory and its YYYY/MM/DD tree. */
export async function listCodexTranscripts(): Promise<CodexTranscript[]> {
  const rootDir = codexSessionsDir();
  if (!rootDir) return [];
  const files = new Map<string, { file: string; parent?: string; mtimeMs: number; size: number }>();
  async function visit(dir: string, depth: number) {
    const entries = await fs.readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 3 && (depth === 0 ? /^\d{4}$/ : /^\d{2}$/).test(entry.name)) {
        await visit(file, depth + 1);
      }
      if (!entry.isFile() || !/^rollout-.+\.jsonl$/.test(entry.name)) continue;
      try {
        const { mtimeMs, size, ino } = await fs.stat(/*turbopackIgnore: true*/ file);
        const meta = await header(file, `${ino}:${mtimeMs}:${size}`);
        if (meta && (files.get(meta.id)?.mtimeMs ?? -Infinity) < mtimeMs) {
          files.set(meta.id, { file, parent: meta.parent, mtimeMs, size });
        }
      } catch {
        // A new header may still be incomplete, or a session just archived.
      }
    }
  }
  await visit(rootDir, 0);

  const roots = new Map<string, CodexTranscript>();
  for (const [id, file] of files) {
    let root = id;
    const seen = new Set<string>();
    let parent = file.parent;
    while (parent && files.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      root = parent;
      parent = files.get(root)!.parent;
    }
    const main = files.get(root)!;
    let t = roots.get(root);
    if (!t) {
      t = { source: "codex", sessionId: `codex-${root}`, file: main.file, mtimeMs: main.mtimeMs, size: main.size, subs: [] };
      roots.set(root, t);
    }
    if (id !== root) {
      t.subs.push({
        agentId: id, parentAgentId: file.parent === root ? undefined : file.parent,
        file: file.file, fingerprint: `${file.mtimeMs}:${file.size}`,
      });
      t.mtimeMs = Math.max(t.mtimeMs, file.mtimeMs);
    }
  }
  return [...roots.values()];
}
