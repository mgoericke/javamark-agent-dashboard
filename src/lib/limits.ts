/**
 * Memory limits. Transcripts can be gigabytes (api-request-blob lines, huge tool
 * outputs), so nothing is read whole and every text is capped while parsing.
 * All values can be changed through env vars (the CLI maps its flags onto them).
 */
const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export interface Limits {
  /** Longest transcript line that is parsed; longer lines are skipped (their tool call is marked as omitted). */
  maxLineBytes: number;
  /** Longest text kept per field (tool output, message, thinking, tool input string). */
  maxTextChars: number;
  /** Memory budget for fully parsed sessions kept in the cache. */
  cacheBytes: number;
  /** Sessions shown in the sidebar before "show more". */
  pageSize: number;
}

export function limits(): Limits {
  return {
    maxLineBytes: num("AGENT_DASHBOARD_MAX_LINE_MB", 8) * 1024 * 1024,
    maxTextChars: num("AGENT_DASHBOARD_MAX_TEXT_KB", 32) * 1024,
    cacheBytes: num("AGENT_DASHBOARD_CACHE_MB", 256) * 1024 * 1024,
    pageSize: num("AGENT_DASHBOARD_PAGE_SIZE", 100),
  };
}

/** Text limit for the session list: just enough for titles. */
export const SUMMARY_TEXT_CHARS = 400;

/** Detach a retained slice from a potentially multi-megabyte transcript line. */
export function copyText(text: string) {
  return Buffer.from(text, "utf16le").toString("utf16le");
}

/** Display marker used by the timeline and inspector to offer full text. */
export function shortenedText(text: string, limit: number, omitted = 0) {
  const missing = (text.length + omitted - limit).toLocaleString("en-US");
  return copyText(text.slice(0, limit)) + "\n… (" + missing + " more characters not loaded)";
}
