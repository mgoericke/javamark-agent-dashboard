/**
 * Loads the full text of ONE field of one event straight from the transcript,
 * for texts that were capped while parsing (see limits.ts). The transcript is
 * streamed; only the matching line is parsed, and nothing goes into the session
 * cache. A tiny cache keeps the last few texts so "load next chunk" is cheap.
 */
import { createReadStream } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { limits } from "../limits";
import { readLines } from "./lines";
import { stripSystemReminders, toolResultText } from "./parser";
import { isValidSessionId, transcriptFile } from "./store";
import { getOpenCodeSession, isOpenCodeSessionId } from "../opencode/store";
import { codexSessionsDir, isCodexSessionId } from "../codex/store";
import { codexText } from "../codex/fulltext";
import { fieldOf, FULLTEXT_FIELDS, type FullTextField } from "../fulltext-ref";

export { FULLTEXT_FIELDS, type FullTextField };

export interface FullTextRequest {
  sessionId: string;
  /** The event id as the dashboard shows it. */
  eventId: string;
  field: FullTextField;
  /** Subagent the event belongs to; its transcript is searched too. */
  agentId?: string;
}

export type FullTextResult =
  | { status: "ok"; text: string }
  | { status: "stream"; chunks: AsyncIterable<string> }
  | { status: "oversized"; file: string; offset: number; bytes: number }
  | { status: "not_found" };

const EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,199}$/;

export function isValidRequest(r: Partial<FullTextRequest>): r is FullTextRequest {
  return (
    typeof r.sessionId === "string" &&
    isValidSessionId(r.sessionId) &&
    typeof r.eventId === "string" &&
    EVENT_ID.test(r.eventId) &&
    FULLTEXT_FIELDS.includes(r.field as FullTextField) &&
    (r.agentId === undefined || isValidSessionId(r.agentId))
  );
}

interface Target {
  /** Substring the raw line must contain (checked before parsing). */
  needle: string;
  extract(line: Record<string, unknown>): string | undefined;
}

type Block = { type?: string; id?: string; text?: string; thinking?: string; input?: unknown; tool_use_id?: string; content?: unknown };
const blocksOf = (line: Record<string, unknown>): Block[] => {
  const c = (line.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(c) ? (c as Block[]) : [];
};

/** Maps an event id + field onto the transcript line that holds it. */
export function targetFor(eventId: string, field: FullTextField): Target | undefined {
  const toolUseId = eventId.replace(/:subagent$/, "");
  switch (field) {
    case "output":
      return {
        needle: `"tool_use_id":"${toolUseId}"`,
        extract: (l) => {
          const b = blocksOf(l).find((x) => x.type === "tool_result" && x.tool_use_id === toolUseId);
          return b ? toolResultText(b.content) : undefined;
        },
      };
    case "input":
    case "prompt":
      return {
        needle: `"id":"${toolUseId}"`,
        extract: (l) => {
          const b = blocksOf(l).find((x) => x.type === "tool_use" && x.id === toolUseId);
          if (!b) return undefined;
          if (field === "prompt") {
            const p = (b.input as { prompt?: unknown } | undefined)?.prompt;
            return typeof p === "string" ? p : undefined;
          }
          return JSON.stringify(b.input, null, 2);
        },
      };
    case "text": {
      // `<uuid>` for prompts and system lines, `<uuid>:<block>` for replies and thinking.
      const m = /^(.*?)(?::(\d+))?$/.exec(eventId)!;
      const uuid = m[1];
      const index = m[2] === undefined ? undefined : Number(m[2]);
      return {
        needle: `"uuid":"${uuid}"`,
        extract: (l) => {
          if (l.uuid !== uuid) return undefined;
          const content = (l.message as { content?: unknown } | undefined)?.content ?? l.content;
          if (index !== undefined) {
            const b = blocksOf(l)[index];
            return b?.text ?? b?.thinking;
          }
          if (typeof content === "string") return l.type === "user" ? stripSystemReminders(content) : content;
          const texts = blocksOf(l).filter((b) => b.type === "text" && b.text).map((b) => b.text!);
          return texts.length ? stripSystemReminders(texts.join("\n")) : undefined;
        },
      };
    }
  }
}

/** Finds the field in one transcript file. */
export async function findInFile(file: string, target: Target, maxLineBytes = limits().maxLineBytes): Promise<FullTextResult> {
  try {
    for await (const line of readLines(file, maxLineBytes)) {
      if (line.oversized) {
        if (line.head.includes(target.needle)) return { status: "oversized", file, offset: line.offset, bytes: line.bytes };
        continue;
      }
      if (!line.text.includes(target.needle)) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line.text);
      } catch {
        continue;
      }
      const text = target.extract(parsed);
      if (text !== undefined) return { status: "ok", text };
    }
  } catch {
    // missing file
  }
  return { status: "not_found" };
}

const recent = new Map<string, string>();
const RECENT_CHARS = 8 * 1024 * 1024;

export async function loadFullText(req: FullTextRequest): Promise<FullTextResult> {
  // Codex event IDs are byte offsets, only meaningful within the selected rollout.
  const codex = isCodexSessionId(req.sessionId);
  const dir = codex ? codexSessionsDir() : "";
  if (dir === undefined) return { status: "not_found" };
  // A later CommandExecution can replace the abbreviated output at the same event ID.
  if (codex && req.field === "output") return codexText(req);
  const key = `${dir}|${req.sessionId}|${req.agentId ?? ""}|${req.eventId}|${req.field}`;
  const hit = recent.get(key);
  if (hit !== undefined) return { status: "ok", text: hit };
  if (isOpenCodeSessionId(req.sessionId) || codex) {
    const r = codex ? await codexText(req) : await openCodeText(req);
    if (r.status === "ok") remember(key, r.text);
    return r;
  }
  const target = targetFor(req.eventId, req.field);
  const main = await transcriptFile(req.sessionId);
  if (!target || !main) return { status: "not_found" };
  const files = [main];
  if (req.agentId) files.unshift(path.join(path.dirname(main), req.sessionId, "subagents", `agent-${req.agentId}.jsonl`));
  for (const file of files) {
    const r = await findInFile(file, target);
    if (r.status === "not_found") continue;
    if (r.status === "ok") remember(key, r.text);
    return r;
  }
  return { status: "not_found" };
}

/** OpenCode: re-reads the session from its database without text limits. */
async function openCodeText(req: FullTextRequest): Promise<FullTextResult> {
  const oc = await getOpenCodeSession(req.sessionId, Infinity);
  const e = oc?.session.events.find((x) => x.id === req.eventId);
  const text = e && fieldOf(e, req.field);
  return text === undefined ? { status: "not_found" } : { status: "ok", text };
}

function remember(key: string, text: string) {
  if (text.length > RECENT_CHARS) return;
  recent.set(key, text);
  let total = 0;
  for (const v of recent.values()) total += v.length;
  for (const k of recent.keys()) {
    if (total <= RECENT_CHARS) break;
    total -= recent.get(k)!.length;
    recent.delete(k);
  }
}

/** Raw bytes of one transcript line (for lines too large to parse), with backpressure. */
export function rawLineStream(file: string, offset: number, bytes: number): ReadableStream<Uint8Array> {
  const s = createReadStream(/*turbopackIgnore: true*/ file, { start: offset, end: offset + bytes - 1 });
  return Readable.toWeb(s) as ReadableStream<Uint8Array>;
}
