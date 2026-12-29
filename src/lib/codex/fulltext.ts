import type { FullTextRequest, FullTextResult } from "../claude/fulltext";
import { byteAt, readLines } from "../claude/lines";
import { fieldOf } from "../fulltext-ref";
import { limits } from "../limits";
import { CodexParser, codexOffset, splitOutput, toolOutput, type OutputReplay } from "./parser";
import { findCodexTranscript } from "./store";

/** Replay only the stdout fragments of this process, under one exit header. */
async function* outputParts(file: string, offsets: number[], terminal: string) {
  const { header, body } = splitOutput(terminal);
  if (header) yield header;
  let next = 0;
  for await (const part of readLines(file, limits().maxLineBytes, offsets[0])) {
    if (part.offset < offsets[next]) continue;
    if (part.offset !== offsets[next] || part.oversized) break;
    yield toolOutput(JSON.parse(part.text).payload).body;
    if (++next === offsets.length) {
      yield body;
      return;
    }
  }
  throw new Error("Rollout changed while reading command output");
}

/** Replay only the requested line and, for tool output, its matching result. */
export async function codexText(req: FullTextRequest): Promise<FullTextResult> {
  const missing = { status: "not_found" } as const;
  const start = codexOffset(req.eventId, req.agentId);
  if (start === undefined) return missing;
  const t = await findCodexTranscript(req.sessionId);
  const file = req.agentId ? t?.subs.find((s) => s.agentId === req.agentId)?.file : t?.file;
  if (!file) return missing;

  const replay: OutputReplay = { offsets: [], length: 0 };
  const parser = new CodexParser({ sessionId: req.sessionId, agentId: req.agentId, textLimit: Infinity, replay });
  let callId: string | undefined;
  let text: string | undefined;
  try {
    // The caller supplies the offset. Only seek to the beginning of a record.
    if (start && await byteAt(file, start - 1) !== 0x0a) return missing;
    for await (const line of readLines(file, limits().maxLineBytes, start)) {
      if (!callId && line.offset !== start) return missing;
      if (callId) {
        const raw = line.oversized ? line.head + line.tail : line.text;
        if (!parser.matchesResult(callId, raw)) continue;
      }
      if (line.oversized) parser.addOversized(line.head, line.tail, line.bytes, line.offset);
      else parser.addLine(line.text, line.offset);
      const event = parser.result().events.find((e) => e.id === req.eventId);
      if (!event) return missing;
      if (event.kind === "tool_call" && event.omittedField === req.field && line.oversized) {
        replay.omitted = { offset: line.offset, bytes: line.bytes };
      }
      text = fieldOf(event, req.field);
      if (event.kind !== "tool_call" || req.field !== "output") break;
      if (replay.aggregate) {
        if (!line.oversized) replay.omitted = undefined;
        break;
      }
      if (text !== undefined && event.name !== "exec_command") break;
      callId = event.toolUseId;
    }
    if (replay.omitted) return { status: "oversized", file, ...replay.omitted };
    // A process that never exited has polls but no final result.
    if (text === undefined && !replay.offsets.length) return missing;
    text ??= "";
    if (replay.aggregate || !replay.offsets.length) return { status: "ok", text };
    const chunks = outputParts(file, replay.offsets, text);
    if (replay.length + text.length > 256 * 1024) return { status: "stream", chunks };
    let output = "";
    for await (const part of chunks) output += part;
    return { status: "ok", text: output };
  } catch {
    // Removed or archived since the list was read.
    return missing;
  }
}
