import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { limits, SUMMARY_TEXT_CHARS } from "../limits";
import { liveActivity, liveEvents, summaryIndex } from "../live/store";
import { mergeLiveEvents } from "../merge";
import { preferGitShellChanges } from "../live/hooks";
import type { ParsedSession, SessionActivity, SessionSummary } from "../schema";
import { maskSession, maskSummary } from "../secrets";
import { CodexParser } from "../codex/parser";
import { isCodexSessionId, listCodexTranscripts, type CodexTranscript } from "../codex/store";
import { readLines } from "./lines";
import { getOpenCodeSession, isOpenCodeSessionId, listOpenCodeSessions, openCodeFingerprints } from "../opencode/store";
import {
  assembleSession,
  sortEvents,
  fileChangesFromHooks,
  summarize,
  TranscriptParser,
  type ParseOptions,
} from "./parser";

/** A session counts as live if it showed activity within this window. */
export const LIVE_WINDOW_MS = 120_000;

export function projectsDir(): string {
  return process.env.CLAUDE_PROJECTS_DIR ?? path.join(os.homedir(), ".claude", "projects");
}

/** Session ids are file names; anything else is rejected to keep lookups inside projectsDir. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const isValidSessionId = (id: string) => SESSION_ID.test(id);

type TranscriptFile = (ClaudeTranscript | CodexTranscript) & {
  /** Name of the Docker Sandbox the transcript was copied from; unset on the host. */
  sandbox?: string;
};

interface ClaudeTranscript {
  source: "claude-code";
  sessionId: string;
  file: string;
  projectDir: string;
  mtimeMs: number;
  size: number;
}

interface SandboxSource { name: string; source: string; online: boolean }

export async function sandboxSources(): Promise<SandboxSource[]> {
  const file = process.env.AGENT_DASHBOARD_SBX_MANIFEST;
  if (!file) return [];
  const text = await fs.readFile(/*turbopackIgnore: true*/ file, "utf8").catch(() => "[]");
  return JSON.parse(text);
}

export async function listTranscriptFiles(root?: string): Promise<(ClaudeTranscript & { sandbox?: string })[]> {
  if (root !== undefined) return scan(root);
  const files: (ClaudeTranscript & { sandbox?: string })[] = await scan(projectsDir());
  for (const { source: dir, name: sandbox } of await sandboxSources()) {
    for (const t of await scan(dir)) files.push({ ...t, sandbox });
  }
  return files;
}

async function scan(root: string): Promise<ClaudeTranscript[]> {
  let projects: string[];
  try {
    projects = await fs.readdir(/*turbopackIgnore: true*/ root);
  } catch {
    return [];
  }
  const out: ClaudeTranscript[] = [];
  for (const project of projects) {
    const dir = path.join(root, project);
    let entries: string[];
    try {
      entries = await fs.readdir(/*turbopackIgnore: true*/ dir);
    } catch {
      continue; // not a directory
    }
    for (const name of entries) {
      if (!name.endsWith(".jsonl")) continue;
      const sessionId = name.slice(0, -".jsonl".length);
      if (!isValidSessionId(sessionId)) continue;
      const file = path.join(dir, name);
      const st = await fs.stat(/*turbopackIgnore: true*/ file).catch(() => undefined);
      if (!st?.isFile()) continue;
      out.push({ source: "claude-code", sessionId, file, projectDir: project, mtimeMs: st.mtimeMs, size: st.size });
    }
  }
  return out;
}

interface SubagentFile {
  agentId: string;
  file: string;
  fingerprint: string;
}

async function subagentFiles(t: TranscriptFile): Promise<SubagentFile[]> {
  if (t.source === "codex") return t.subs;
  const dir = path.join(path.dirname(t.file), t.sessionId, "subagents");
  let names: string[];
  try {
    names = await fs.readdir(/*turbopackIgnore: true*/ dir);
  } catch {
    return [];
  }
  const out: SubagentFile[] = [];
  for (const name of names.filter((n) => n.endsWith(".jsonl")).sort()) {
    const file = path.join(dir, name);
    try {
      const st = await fs.stat(/*turbopackIgnore: true*/ file);
      out.push({ agentId: name.slice(0, -".jsonl".length).replace(/^agent-/, ""), file, fingerprint: `${st.mtimeMs}:${st.size}` });
    } catch {
      // removed meanwhile
    }
  }
  return out;
}

/**
 * Parse state of one transcript file that can be continued when the file grows:
 * Both transcript formats append, so a live session costs only its new lines.
 */
interface Tail {
  parser: TranscriptParser | CodexParser;
  /** Bytes parsed so far (always at a line boundary). */
  offset: number;
  /** The byte before `offset`, to notice a rewritten file. */
  lastByte?: number;
  /** File identity (inode); a new file under the same name starts over. */
  ino?: number;
}

async function byteAt(file: string, pos: number): Promise<number | undefined> {
  const fh = await fs.open(/*turbopackIgnore: true*/ file, "r");
  try {
    const buf = Buffer.alloc(1);
    const { bytesRead } = await fh.read(buf, 0, 1, pos);
    return bytesRead ? buf[0] : undefined;
  } finally {
    await fh.close();
  }
}

/** Brings `tail` up to the end of `file` (or starts a new one); never reads the file whole. */
async function advance(file: string, tail: Tail | undefined, opts: ParseOptions & Pick<TranscriptFile, "source" | "sessionId">): Promise<Tail> {
  const st = await fs.stat(/*turbopackIgnore: true*/ file);
  let t = tail;
  if (t && (t.ino !== st.ino || st.size < t.offset || (t.offset > 0 && (await byteAt(file, t.offset - 1)) !== t.lastByte))) {
    t = undefined; // replaced or rewritten: start over
  }
  if (!t) {
    const parser = opts.source === "codex" ? new CodexParser(opts) : new TranscriptParser(opts);
    t = { parser, offset: 0, ino: st.ino };
  }
  if (st.size === t.offset) return t;
  const maxLineBytes = opts.maxLineBytes ?? limits().maxLineBytes;
  for await (const line of readLines(file, maxLineBytes, t.offset)) {
    if (!line.terminated) {
      // Possibly still being written: only take it if it is complete JSON.
      if (line.oversized) break;
      try {
        JSON.parse(line.text);
      } catch {
        break;
      }
    }
    if (line.oversized) t.parser.addOversized(line.head, line.tail, line.bytes, line.offset);
    else t.parser.addLine(line.text, line.offset);
    t.offset = line.end;
  }
  if (t.offset > 0) t.lastByte = await byteAt(file, t.offset - 1);
  return t;
}

interface Tails {
  main?: Tail;
  subs: Map<string, Tail>;
}

async function parseSession(t: TranscriptFile, subs: SubagentFile[], textLimit: number, prev?: Tails) {
  const { maxLineBytes } = limits();
  const tails: Tails = { subs: new Map() };
  const opts = { source: t.source, sessionId: t.sessionId, textLimit, maxLineBytes };
  tails.main = await advance(t.file, prev?.main, opts);
  for (const sub of subs) {
    tails.subs.set(sub.agentId, await advance(sub.file, prev?.subs.get(sub.agentId), { ...opts, agentId: sub.agentId }));
  }
  const session = assembleSession(
    t.sessionId,
    tails.main.parser.result(),
    [...tails.subs.values()].map((x) => x.parser.result()),
  );
  if (t.sandbox) {
    session.summary.sandbox = t.sandbox;
    for (const event of session.events) event.sessionId = t.sessionId;
  }
  const approxBytes = [tails.main, ...tails.subs.values()].reduce((n, x) => n + x.parser.approxBytes, 0);
  return { session, approxBytes, tails };
}

const fingerprintOf = (t: TranscriptFile, subs: SubagentFile[]) =>
  [`${t.mtimeMs}:${t.size}`, ...subs.map((s) => `${s.agentId}=${s.fingerprint}`)].join("|");

/**
 * Fully parsed sessions, least recently used first. Bounded by a memory budget
 * (AGENT_DASHBOARD_CACHE_MB); the session being viewed is always kept.
 */
type CacheEntry = { key: string; session: ParsedSession; bytes: number; tails: Tails };
const g = globalThis as typeof globalThis & {
  __agentDashboardSessions?: Map<string, CacheEntry>;
  __agentDashboardSummaries?: Map<string, { key: string; summary: SessionSummary }>;
  __agentDashboardLiteTails?: Map<string, Tails>;
  __agentDashboardInflight?: Map<string, Promise<unknown>>;
};
const cache = (g.__agentDashboardSessions ??= new Map());
const summaries = (g.__agentDashboardSummaries ??= new Map());
/** Summary parse state of recently changed (live) files, so a growing file isn't re-read. */
const liteTails = (g.__agentDashboardLiteTails ??= new Map());
const LITE_TAILS = 16;
/** Parses in progress: a second request for the same file waits for the first. */
const inflight = (g.__agentDashboardInflight ??= new Map());

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function load(t: TranscriptFile): Promise<ParsedSession> {
  return once(`full:${t.file}`, async () => {
    const subs = await subagentFiles(t);
    const key = fingerprintOf(t, subs);
    const hit = cache.get(t.file);
    cache.delete(t.file); // re-inserted below as most recently used
    if (hit?.key === key) {
      cache.set(t.file, hit);
      return hit.session;
    }
    const { session, approxBytes, tails } = await parseSession(t, subs, limits().maxTextChars, hit?.tails);
    cache.set(t.file, { key, session, bytes: approxBytes, tails });
    let total = 0;
    for (const v of cache.values()) total += v.bytes;
    for (const [file, v] of cache) {
      if (total <= limits().cacheBytes || file === t.file) break;
      cache.delete(file);
      total -= v.bytes;
    }
    return session;
  });
}

/**
 * Summary of one session for the list: from memory, then the SQLite index, and
 * only parsed (with tiny text limits) when the file changed. A file that keeps
 * changing is continued from where the last parse stopped.
 */
async function summaryOf(t: TranscriptFile): Promise<SessionSummary> {
  const subs = await subagentFiles(t);
  const key = fingerprintOf(t, subs);
  const mem = summaries.get(t.file);
  if (mem?.key === key) return mem.summary;
  return once(`lite:${t.file}:${key}`, async () => {
    const full = cache.get(t.file);
    let summary: SessionSummary | undefined = full?.key === key ? full.session.summary : undefined;
    if (!summary && !mem && !t.sandbox) {
      const stored = summaryIndex.get(t.file, key);
      if (stored) summary = JSON.parse(stored) as SessionSummary;
    }
    if (!summary && full) summary = (await load(t)).summary; // open session: continue its full parse
    if (!summary) {
      const prev = liteTails.get(t.file);
      const { session, tails } = await parseSession(t, subs, SUMMARY_TEXT_CHARS, prev);
      summary = { ...session.summary };
      delete summary.truncatedEvents; // only meaningful with the full text limit
      if (!t.sandbox) summaryIndex.put(t.file, key, JSON.stringify(summary));
      // Keep the state only for files that changed after a first look (live ones).
      liteTails.delete(t.file);
      if (mem || prev) {
        liteTails.set(t.file, tails);
        if (liteTails.size > LITE_TAILS) liteTails.delete(liteTails.keys().next().value!);
      }
    }
    summaries.set(t.file, { key, summary });
    return summary;
  });
}

/** Runs `fn` over `items` with at most `n` in flight. */
async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function allTranscripts(): Promise<TranscriptFile[]> {
  const [claude, codex] = await Promise.all([listTranscriptFiles(), listCodexTranscripts()]);
  return [...claude, ...codex];
}

/** Path of a session's main transcript, if there is one. */
export async function transcriptFile(sessionId: string): Promise<string | undefined> {
  if (!isValidSessionId(sessionId)) return undefined;
  return (await listTranscriptFiles()).find((f) => f.sessionId === sessionId)?.file;
}

/** mtime:size per session (OpenCode: its rows), used by the live watcher to detect changes. */
export async function transcriptFingerprints(): Promise<Map<string, string>> {
  const files = await allTranscripts();
  const out = new Map(files.map((t) => [t.sessionId, fingerprintOf(t, t.source === "codex" ? t.subs : [])]));
  for (const [id, fp] of await openCodeFingerprints()) out.set(id, fp);
  if (process.env.AGENT_DASHBOARD_SBX_MANIFEST) {
    out.set("@environments", JSON.stringify((await sandboxSources()).map(s => [s.name, s.online])));
  }
  return out;
}

function activity(lastMs: number[], now = Date.now()): SessionActivity {
  const last = Math.max(...lastMs.filter(Number.isFinite));
  if (!Number.isFinite(last)) return { live: false };
  return { lastActivityAt: new Date(last).toISOString(), live: now - last < LIVE_WINDOW_MS };
}

export type SessionListItem = SessionSummary &
  SessionActivity & { projectDir?: string; transcriptPath?: string };

export async function listSessions(): Promise<SessionListItem[]> {
  const files = await allTranscripts();
  const live = liveActivity();
  // At most two transcripts are parsed at a time, each streamed with tiny text limits.
  const items: SessionListItem[] = await mapLimit(files, 2, async (t) => ({
      ...(await summaryOf(t)),
      ...activity([t.mtimeMs, Date.parse(live.get(t.sessionId) ?? "")]),
      projectDir: t.source === "claude-code" ? t.projectDir : undefined,
      transcriptPath: t.sandbox ? undefined : t.file,
    }));
  for (const oc of await listOpenCodeSessions()) {
    items.push({ ...oc.summary, ...activity([oc.lastMs]), transcriptPath: oc.where });
  }
  // Sessions only known from hooks so far (transcript not found).
  const known = new Set(files.map((t) => t.sessionId));
  for (const [id, last] of live) {
    if (known.has(id)) continue;
    const s = await getRawSession(id);
    if (s) items.push({ ...s.summary, ...activity([Date.parse(last)]) });
  }
  return items.map(maskSummary).sort((a, b) =>
    (b.lastActivityAt ?? b.endedAt ?? "").localeCompare(a.lastActivityAt ?? a.endedAt ?? ""),
  );
}

/** A session as the UI and APIs show it: with obvious secrets masked (unless turned off). */
export async function getSession(id: string): Promise<(ParsedSession & SessionActivity) | undefined> {
  const session = await getRawSession(id);
  return session && maskSession(session);
}

async function getRawSession(id: string): Promise<(ParsedSession & SessionActivity) | undefined> {
  if (!isValidSessionId(id)) return undefined;
  if (isCodexSessionId(id)) {
    const t = (await listCodexTranscripts()).find((f) => f.sessionId === id);
    if (t) return { ...(await load(t)), ...activity([t.mtimeMs]) };
  }
  if (isOpenCodeSessionId(id)) {
    const oc = await getOpenCodeSession(id);
    if (oc) return { ...oc.session, ...activity([oc.lastMs]) };
  }
  const t = (await listTranscriptFiles()).find((f) => f.sessionId === id);
  const live = liveEvents(id).map((r) => r.event);
  const lastLive = Date.parse(liveActivity().get(id) ?? "");
  if (t) {
    const parsed = await load(t);
    if (!live.length) return { ...parsed, ...activity([t.mtimeMs]) };
    const merged = mergeLiveEvents(parsed.events, live);
    const hookChanges = fileChangesFromHooks(merged, parsed.summary.cwd);
    const events = preferGitShellChanges(hookChanges.length ? sortEvents([...merged, ...hookChanges]) : merged);
    return {
      events,
      summary: { ...summarize(id, events, metaOf(parsed.summary)) },
      ...activity([t.mtimeMs, lastLive]),
    };
  }
  if (!live.length) return undefined;
  const start = live.find((e) => e.kind === "session_start" && e.cwd);
  const cwd = start?.kind === "session_start" ? start.cwd : undefined;
  const events = preferGitShellChanges(sortEvents([...live, ...fileChangesFromHooks(live, cwd)]));
  return { events, summary: summarize(id, events, {}), ...activity([lastLive]) };
}

/** Recovers the transcript metadata summarize() needs from an existing summary. */
function metaOf(s: SessionSummary) {
  return {
    customTitle: s.title,
    costUsd: s.costUsd,
    cwd: s.cwd,
    gitBranch: s.gitBranch,
    agentVersion: s.agentVersion,
  };
}
