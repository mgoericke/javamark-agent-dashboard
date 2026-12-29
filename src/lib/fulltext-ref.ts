import type { SessionEvent } from "./schema";

export const FULLTEXT_FIELDS = ["output", "input", "text", "prompt"] as const;
export type FullTextField = (typeof FULLTEXT_FIELDS)[number];

export function fieldOf(e: SessionEvent, field: FullTextField): string | undefined {
  if (field === "text") return "text" in e ? e.text : undefined;
  if (field === "output") return e.kind === "tool_call" ? e.output : undefined;
  if (field === "input") return e.kind === "tool_call" ? JSON.stringify(e.input, null, 2) : undefined;
  return e.kind === "subagent" ? e.prompt : undefined;
}

/**
 * Just the fields FullText needs, so the client props don't carry a second copy
 * of the event's texts. `omittedBytes` only applies to the side of a tool call
 * whose transcript line was skipped.
 */
export function fullTextRef(e: SessionEvent, field: FullTextField) {
  const omitted = e.kind === "tool_call" && e.omittedField === field ? e.omittedBytes : undefined;
  return { id: e.id, agentId: e.agentId, origin: e.origin, truncated: e.truncated, omittedBytes: omitted };
}

export const hasTruncationMarker = (text: string) => /more (?:characters|items) not loaded\)/.test(text);

/**
 * What the timeline sends to the browser for one text: at most `limit`
 * characters; the rest is fetched on demand ("Show all" / "Load full text").
 */
export function clipText(text: string, limit: number) {
  const capped = hasTruncationMarker(text) || text.endsWith("… (truncated)");
  if (text.length <= limit) return { text, hiddenChars: 0, capped };
  return { text: text.slice(0, limit), hiddenChars: text.length - limit, capped };
}
