/**
 * Masks obvious secrets (API keys, tokens, passwords, private keys) in everything
 * the dashboard shows. Transcripts are plain text: a session that read a `.env`
 * file or printed a token has the value in its transcript, and it would show up
 * in the timeline, the inspector, diffs and downloads.
 *
 * Masking only changes what the dashboard displays and serves; transcripts are
 * never modified. On by default, off with AGENT_DASHBOARD_MASK_SECRETS=0
 * (CLI: --no-mask-secrets).
 *
 * The rules are deliberately conservative heuristics: well-known token formats,
 * and values of keys whose name says they are secret. They catch the obvious
 * cases, not every secret.
 */
import { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { ParsedSession, SessionEvent, SessionSummary } from "./schema";

/** What a masked value is replaced with (fixed length, so the length of the secret doesn't leak). */
export const MASK = "••••••••";

export function maskingEnabled(): boolean {
  const v = (process.env.AGENT_DASHBOARD_MASK_SECRETS ?? "").trim().toLowerCase();
  return !["0", "false", "off", "no"].includes(v);
}

const KEY_BEGIN = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
const KEY_END = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;

/** Known token formats. `keep` = length of the non-secret prefix that stays visible (e.g. "ghp_"). */
const TOKENS: { re: RegExp; keep: number | ((m: string) => number) }[] = [
  // Private key blocks (PEM, OpenSSH); a block cut off by a text limit is masked to the end.
  {
    re: new RegExp(String.raw`${KEY_BEGIN.source}[\s\S]*?(?:${KEY_END.source}|$)`, "g"),
    keep: (m) => m.indexOf("-----", 5) + 5,
  },
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g, keep: 7 }, // Anthropic
  { re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, keep: 3 }, // OpenAI and similar
  { re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g, keep: 4 }, // GitHub
  { re: /\bgithub_pat_[A-Za-z0-9_]{22,}/g, keep: 11 },
  { re: /\bglpat-[A-Za-z0-9_-]{20,}/g, keep: 6 }, // GitLab
  { re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, keep: 4 }, // AWS access key id
  { re: /\bAIza[0-9A-Za-z_-]{35}/g, keep: 4 }, // Google API key
  { re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, keep: 5 }, // Slack
  { re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g, keep: 8 }, // Stripe
  { re: /\bnpm_[A-Za-z0-9]{36}\b/g, keep: 4 },
  { re: /\bhf_[A-Za-z0-9]{30,}/g, keep: 3 }, // Hugging Face
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, keep: 3 }, // JWT
];

/** Key names that say their value is secret: the name ends with one of these words. */
const SECRET_KEY =
  "[A-Za-z0-9_.-]*?(?:secret|token|password|passwd|passphrase|api[_-]?key|apikey|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|credentials?|auth[_-]?key|signing[_-]?key|encryption[_-]?key)";
/** Ends a value: whitespace, quotes, and escaped line breaks inside JSON text. */
const VALUE = String.raw`(?:(?!\\[nrt"])[^\s"'\`])+`;

const SECRET_KEY_ONLY = new RegExp(`^${SECRET_KEY}$`, "i");

/** Include added and removed diff lines, and the first line of JSON string values. */
const ENV_LINE = new RegExp(
  String.raw`(^|\n|\\n|")([+-]?[ \t]*(?:export[ \t]+)?${SECRET_KEY}[ \t]*=[ \t]*)(["']?)(${VALUE})`,
  "gi",
);
/** `key: "value"`, `"key": "value"`, `key = 'value'`: quoted values (code, JSON, YAML, TOML). */
const QUOTED = new RegExp(
  String.raw`(\b${SECRET_KEY}(?:\\?["'])?[ \t]*[:=][ \t]*)(\\?["'])((?:(?!\2)[^\s\\"'])+)(\2)`,
  "gi",
);
/** `key: value` / `key=value` without quotes elsewhere in a line (YAML, CLI flags, logs). */
const BARE = new RegExp(String.raw`(\b${SECRET_KEY}[ \t]*[:=][ \t]*)(${VALUE})`, "gi");
/** `Authorization: Bearer …`, `Bearer …` */
const BEARER = /(\b(?:Bearer|Basic)[ \t]+)([A-Za-z0-9._~+/=-]{16,})/g;
/** Credentials in URLs: scheme://user:password@host */
const URL_CREDS = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"'`]+:)([^\s@/"'`]+)(@)/gi;

/** A bare value that is code or a placeholder, not a secret. */
function looksLikeCode(v: string): boolean {
  if (v.length < 8) return true;
  if (v.startsWith(MASK) || v.includes("••")) return true;
  if (/^[$%{<(\[]|^(?:process|os|env|import|self|this|config|settings)\b/.test(v)) return true;
  if (/[()[\]{}<>;,]/.test(v)) return true;
  // Identifiers and dotted names (types, variables, `foo.bar`), unless long and digit-bearing.
  if (/^[A-Za-z_][\w.]*$/.test(v) && !/\d/.test(v)) return true;
  return false;
}

/** Placeholders that are shown as they are even in `.env` lines. */
function isPlaceholder(v: string): boolean {
  return v === "" || /^\$/.test(v) || /^(?:x+|\*+|•+|changeme|your[_-].*|<.*>|\{\{.*\}\}|null|none|true|false|undefined)$/i.test(v);
}

export interface MaskResult {
  text: string;
  /** Number of values that were masked. */
  count: number;
}

/** Masks the secrets in one text. */
export function maskSecrets(text: string): MaskResult {
  if (!text || text.length < 8) return { text, count: 0 };
  let count = 0;
  let out = text;
  for (const { re, keep } of TOKENS) {
    out = out.replace(re, (m) => {
      count++;
      const k = typeof keep === "number" ? keep : keep(m);
      return m.slice(0, k) + MASK;
    });
  }
  out = out.replace(ENV_LINE, (m, start: string, key: string, quote: string, value: string) => {
    if (isPlaceholder(value) || value.includes("••")) return m;
    count++;
    return `${start}${key}${quote}${MASK}`;
  });
  out = out.replace(QUOTED, (m, key: string, open: string, value: string, close: string) => {
    if (value.length < 4 || isPlaceholder(value) || value.includes("••")) return m;
    count++;
    return `${key}${open}${MASK}${close}`;
  });
  out = out.replace(BARE, (m, key: string, value: string) => {
    if (looksLikeCode(value) || isPlaceholder(value)) return m;
    count++;
    return `${key}${MASK}`;
  });
  out = out.replace(BEARER, (m, pre: string, value: string) => {
    if (value.includes("••") || !/\d/.test(value)) return m;
    count++;
    return `${pre}${MASK}`;
  });
  out = out.replace(URL_CREDS, (m, pre: string, pass: string, at: string) => {
    if (pass.includes("••") || pass.startsWith("$")) return m;
    count++;
    return `${pre}${MASK}${at}`;
  });
  return { text: out, count };
}

/** Masks every string inside a JSON-like value (tool inputs). */
function maskDeep(value: unknown, add: (n: number) => void): unknown {
  if (typeof value === "string") {
    const r = maskSecrets(value);
    add(r.count);
    return r.count ? r.text : value;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const m = maskDeep(v, add);
      if (m !== v) changed = true;
      return m;
    });
    return changed ? out : value;
  }
  if (value && typeof value === "object") {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      // A secret-named key with a plain string value, e.g. { "apiKey": "abc123" } in a tool input.
      if (typeof v === "string" && v.length >= 4 && SECRET_KEY_ONLY.test(k) && !isPlaceholder(v) && !v.includes("••")) {
        add(1);
        out[k] = MASK;
        changed = true;
        continue;
      }
      const m = maskDeep(v, add);
      if (m !== v) changed = true;
      out[k] = m;
    }
    return changed ? out : value;
  }
  return value;
}

/** Masked copies of events, keyed by the original (events of cached sessions are reused). */
const g = globalThis as typeof globalThis & { __agentDashboardMasked?: WeakMap<object, { event: SessionEvent; count: number }> };
const memo = (g.__agentDashboardMasked ??= new WeakMap());

const memoLists = new WeakMap<SessionEvent[], { events: SessionEvent[]; count: number }>();

const TEXT_FIELDS = ["text", "output", "partialOutput", "diff", "prompt", "description", "subagentType", "path"] as const;

/** Masks one event; returns the same object (count 0) when nothing was found. */
export function maskEvent(e: SessionEvent): { event: SessionEvent; count: number } {
  const hit = memo.get(e);
  if (hit) return hit;
  let count = 0;
  const add = (n: number) => (count += n);
  let out: SessionEvent = e;
  const rec = e as unknown as Record<string, unknown>;
  for (const f of TEXT_FIELDS) {
    const v = rec[f];
    if (typeof v !== "string") continue;
    const r = maskSecrets(v);
    if (r.count) {
      add(r.count);
      out = { ...out, [f]: r.text } as SessionEvent;
    }
  }
  if (e.kind === "tool_call") {
    const input = maskDeep(e.input, add);
    if (input !== e.input) out = { ...(out as typeof e), input };
  }
  const result = { event: out, count };
  memo.set(e, result);
  return result;
}

/** Masks a session title (from the first prompt) and other summary texts. */
export function maskSummary<T extends SessionSummary>(s: T): T {
  if (!maskingEnabled()) return s;
  const title = maskText(s.title);
  const filesChanged = s.filesChanged.map(maskText);
  return title !== s.title || filesChanged.some((file, i) => file !== s.filesChanged[i])
    ? { ...s, title, filesChanged }
    : s;
}

/** Masks a whole session; `summary.maskedSecrets` tells the UI how many values were hidden. */
export function maskSession<T extends ParsedSession>(session: T): T {
  if (!maskingEnabled()) return session;
  let hit = memoLists.get(session.events);
  if (!hit) {
    let count = 0;
    const masked = session.events.map((e) => {
      const r = maskEvent(e);
      count += r.count;
      return r.event;
    });
    // Unchanged sessions keep their event array (cheap, and keeps identity for caches).
    hit = { events: count ? masked : session.events, count };
    memoLists.set(session.events, hit);
  }
  const { events, count } = hit;
  const summary = maskSummary(session.summary);
  return { ...session, events, summary: count || summary !== session.summary ? { ...summary, maskedSecrets: count } : summary };
}

/** Masks a single live event before it is sent to the browser. */
export function maskLiveEvent(e: SessionEvent): SessionEvent {
  return maskingEnabled() ? maskEvent(e).event : e;
}

/** Masks a text that is served on its own (full text, downloads). */
export function maskText(text: string): string {
  return maskingEnabled() ? maskSecrets(text).text : text;
}

const MAX_CARRY = 64 * 1024;
const CONTINUATION = new RegExp("^" + VALUE);
const CREDENTIALS = [...TOKENS.map(({ re }) => re), ENV_LINE, QUOTED, BARE, BEARER, URL_CREDS];

/** Leave room on both sides to recognize credentials crossing the cut, even on a line without separators. */
function maskBoundary(text: string) {
  const line = text.lastIndexOf("\n") + 1;
  if (text.length - line <= MAX_CARRY) return { cut: line, inValue: false };
  let cut = text.length - MAX_CARRY / 2;
  for (const re of CREDENTIALS) {
    for (const match of text.matchAll(re)) {
      if (match.index >= cut) break;
      const end = match.index + match[0].length;
      if (end <= cut) continue;
      if (text.length - match.index <= MAX_CARRY) cut = match.index;
      // The value itself exceeds the buffer. Mask it now and suppress any
      // continuation up to the delimiter without retaining the whole secret.
      else if (maskSecrets(match[0]).count) return { cut: end, inValue: end === text.length };
    }
  }
  return { cut, inValue: false };
}

/** Polls can split a line anywhere. Mask complete lines together and keep a bounded suffix of long lines. */
export async function* maskTextChunks(chunks: AsyncIterable<string>) {
  if (!maskingEnabled()) return yield* chunks;
  let carry = "";
  let skipping = false;
  // Keep the preceding character for word-boundary checks when a long line continues.
  let previous = "";
  const mask = (text: string) => maskSecrets(previous + text).text.slice(previous.length);
  for await (const chunk of chunks) {
    const text = carry + (skipping ? chunk.replace(CONTINUATION, "") : chunk);
    if (!text) continue;
    const boundary = maskBoundary(text);
    skipping = boundary.inValue;
    let cut = boundary.cut;
    if (!cut) {
      carry = text;
      continue;
    }
    carry = text.slice(cut);
    // For a private key spanning lines, retain just its opening marker until the end marker arrives.
    const start = text.lastIndexOf("-----BEGIN ", cut - 1);
    if (start >= 0) {
      const block = text.slice(start, cut);
      const begin = KEY_BEGIN.exec(block);
      if (begin && !KEY_END.test(block)) {
        carry = begin[0] + carry;
        cut = start;
      }
    }
    if (cut) {
      yield mask(text.slice(0, cut));
      previous = text[cut - 1];
    }
  }
  if (carry) yield mask(carry);
}

export function textStream(chunks: AsyncIterable<string>) {
  return (NodeReadableStream.from(chunks) as ReadableStream<string>).pipeThrough(new TextEncoderStream());
}

/** Raw transcript lines use the same masking boundaries as multi-poll output. */
export function maskStream(input: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  if (!maskingEnabled()) return input;
  async function* decoded() {
    const decoder = new TextDecoder();
    for await (const bytes of input as NodeReadableStream<Uint8Array>) yield decoder.decode(bytes, { stream: true });
    yield decoder.decode();
  }
  return textStream(maskTextChunks(decoded()));
}
