/**
 * OpenCode sessions, read straight from OpenCode's SQLite database (read-only).
 *
 * Location: OPENCODE_DATA_DIR, else $XDG_DATA_HOME/opencode, else ~/.local/share/opencode
 * (the same on macOS). Every `opencode*.db` there is read (release channels use
 * `opencode-<channel>.db`). AGENT_DASHBOARD_OPENCODE=0 turns OpenCode support off.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { limits, SUMMARY_TEXT_CHARS } from "../limits";
import { summaryIndex } from "../live/store";
import type { ParsedSession, SessionSummary } from "../schema";
import {
  buildOpenCodeSession,
  type OcRows,
  type OcSessionRow,
  type OcV1MessageRow,
  type OcV1PartRow,
  type OcV2MessageRow,
  type OcV2PartRow,
} from "./parser";

export function openCodeDataDir(): string {
  if (process.env.OPENCODE_DATA_DIR) return process.env.OPENCODE_DATA_DIR;
  const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(xdg, "opencode");
}

export const openCodeEnabled = () => !/^(0|false|off|no)$/i.test(process.env.AGENT_DASHBOARD_OPENCODE ?? "");

/** OpenCode session ids look like `ses_…`. */
export const isOpenCodeSessionId = (id: string) => /^ses_[A-Za-z0-9]+$/.test(id);

type Layout = "v1" | "v2";

interface OcDb {
  file: string;
  db: DatabaseSync;
  layout: Layout;
  /** mtime:size of the db and its WAL; unchanged means nothing was written. */
  stamp: string;
  /** Root session id → fingerprint of the whole tree (root + subagent sessions). */
  fingerprints: Map<string, string>;
  roots: Map<string, OcSessionRow>;
}

const g = globalThis as typeof globalThis & {
  __agentDashboardOc?: Map<string, OcDb>;
  __agentDashboardOcCache?: Map<string, { key: string; session: ParsedSession; bytes: number }>;
  __agentDashboardOcSummaries?: Map<string, { key: string; summary: SessionSummary }>;
};
const dbs = (g.__agentDashboardOc ??= new Map());
const cache = (g.__agentDashboardOcCache ??= new Map());
const summaries = (g.__agentDashboardOcSummaries ??= new Map());

async function stampOf(file: string): Promise<string | undefined> {
  const parts: string[] = [];
  for (const f of [file, `${file}-wal`]) {
    try {
      const st = await fs.stat(/*turbopackIgnore: true*/ f);
      parts.push(`${st.mtimeMs}:${st.size}`);
    } catch {
      if (f === file) return undefined;
    }
  }
  return parts.join("|");
}

async function dbFiles(): Promise<string[]> {
  const dir = openCodeDataDir();
  try {
    const names = await fs.readdir(/*turbopackIgnore: true*/ dir);
    return names.filter((n) => /^opencode.*\.db$/.test(n)).sort().map((n) => path.join(dir, n));
  } catch {
    return [];
  }
}

function layoutOf(db: DatabaseSync): Layout | undefined {
  const tables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name),
  );
  if (tables.has("session_v2") && tables.has("session_message")) return "v2";
  if (tables.has("session") && tables.has("message") && tables.has("part")) return "v1";
  return undefined;
}

const SESSION_COLS = "id, parent_id, title, directory, version, time_created, time_updated";

/** Reads session rows and per-tree fingerprints; cheap enough to run on every poll. */
function scan(db: DatabaseSync, layout: Layout) {
  const sessionTable = layout === "v2" ? "session_v2" : "session";
  const messageTable = layout === "v2" ? "session_message" : "message";
  const sessions = db.prepare(`SELECT ${SESSION_COLS} FROM ${sessionTable}`).all() as unknown as OcSessionRow[];
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const rootOf = (s: OcSessionRow) => {
    let cur = s;
    for (let i = 0; i < 32 && cur.parent_id && byId.has(cur.parent_id); i++) cur = byId.get(cur.parent_id)!;
    return cur.id;
  };
  const stats = db
    .prepare(`SELECT session_id AS id, COUNT(*) AS n, MAX(time_updated) AS t FROM ${messageTable} GROUP BY session_id`)
    .all() as { id: string; n: number; t: number }[];
  const partStats = (
    layout === "v1"
      ? db.prepare("SELECT session_id AS id, COUNT(*) AS n, MAX(time_updated) AS t FROM part GROUP BY session_id").all()
      : hasTable(db, "session_part")
        ? db.prepare("SELECT session_id AS id, COUNT(*) AS n, MAX(time_updated) AS t FROM session_part GROUP BY session_id").all()
        : []
  ) as { id: string; n: number; t: number }[];
  const per = new Map<string, string>();
  for (const r of [...stats, ...partStats]) per.set(r.id, `${per.get(r.id) ?? ""}${r.n}:${r.t};`);

  const roots = new Map<string, OcSessionRow>();
  const trees = new Map<string, string[]>();
  for (const s of sessions) {
    const root = rootOf(s);
    if (root === s.id) roots.set(s.id, s);
    const list = trees.get(root) ?? [];
    list.push(`${s.id}=${s.time_updated}:${per.get(s.id) ?? ""}`);
    trees.set(root, list);
  }
  const fingerprints = new Map<string, string>();
  for (const [root, parts] of trees) if (roots.has(root)) fingerprints.set(root, parts.sort().join("|"));
  return { roots, fingerprints };
}

const hasTable = (db: DatabaseSync, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

/** Opens (or refreshes) every OpenCode database; skips files it cannot read. */
async function openAll(): Promise<OcDb[]> {
  if (!openCodeEnabled()) return [];
  const files = await dbFiles();
  for (const file of dbs.keys()) {
    if (!files.includes(file)) {
      dbs.get(file)?.db.close();
      dbs.delete(file);
    }
  }
  const out: OcDb[] = [];
  for (const file of files) {
    const stamp = await stampOf(file);
    if (!stamp) continue;
    let entry = dbs.get(file);
    if (entry && entry.stamp === stamp) {
      out.push(entry);
      continue;
    }
    try {
      const db = entry?.db ?? new DatabaseSync(file, { readOnly: true });
      const layout = entry?.layout ?? layoutOf(db);
      if (!layout) {
        if (!entry) db.close();
        continue;
      }
      entry = { file, db, layout, stamp, ...scan(db, layout) };
      dbs.set(file, entry);
      out.push(entry);
    } catch {
      // locked, corrupt or an unknown layout: leave it out
    }
  }
  return out;
}

/** Rows of one session tree. */
function readRows(entry: OcDb, rootId: string): OcRows {
  const { db, layout } = entry;
  const sessionTable = layout === "v2" ? "session_v2" : "session";
  const tree = db
    .prepare(
      `WITH RECURSIVE tree(id) AS (SELECT id FROM ${sessionTable} WHERE id = ?
         UNION SELECT s.id FROM ${sessionTable} s JOIN tree ON s.parent_id = tree.id)
       SELECT ${SESSION_COLS} FROM ${sessionTable} WHERE id IN (SELECT id FROM tree)`,
    )
    .all(rootId) as unknown as OcSessionRow[];
  const ids = tree.map((s) => s.id);
  const marks = ids.map(() => "?").join(",");
  if (layout === "v1") {
    const messages = db
      .prepare(`SELECT id, session_id, time_created, data FROM message WHERE session_id IN (${marks}) ORDER BY time_created, id`)
      .all(...ids) as unknown as OcV1MessageRow[];
    const parts = db
      .prepare(`SELECT id, message_id, session_id, time_created, data FROM part WHERE session_id IN (${marks}) ORDER BY message_id, id`)
      .all(...ids) as unknown as OcV1PartRow[];
    return { layout, sessions: tree, messages, parts };
  }
  const messages = db
    .prepare(`SELECT id, session_id, type, seq, time_created, data FROM session_message WHERE session_id IN (${marks}) ORDER BY session_id, seq`)
    .all(...ids) as unknown as OcV2MessageRow[];
  const parts = hasTable(db, "session_part")
    ? (db
        .prepare(`SELECT message_id, ordinal, type, time_created, data FROM session_part WHERE session_id IN (${marks}) ORDER BY message_id, ordinal`)
        .all(...ids) as unknown as OcV2PartRow[])
    : [];
  return { layout, sessions: tree, messages, parts };
}

async function locate(id: string) {
  if (!isOpenCodeSessionId(id)) return undefined;
  for (const entry of await openAll()) {
    const fp = entry.fingerprints.get(id);
    if (fp !== undefined) return { entry, key: `${entry.file}#${id}`, fp };
  }
  return undefined;
}

export interface OpenCodeListItem {
  summary: SessionSummary;
  /** Last write time (ms) of the session tree. */
  lastMs: number;
  /** Database file and session, as shown for the transcript path. */
  where: string;
}

/** Summaries of all root sessions in all OpenCode databases. */
export async function listOpenCodeSessions(): Promise<OpenCodeListItem[]> {
  const out: OpenCodeListItem[] = [];
  for (const entry of await openAll()) {
    for (const [id, root] of entry.roots) {
      const key = `${entry.file}#${id}`;
      const fp = entry.fingerprints.get(id) ?? "";
      let summary = summaries.get(key)?.key === fp ? summaries.get(key)!.summary : undefined;
      if (!summary) {
        const full = cache.get(key);
        if (full?.key === fp) summary = full.session.summary;
      }
      if (!summary) {
        const stored = summaryIndex.get(key, fp);
        if (stored) summary = JSON.parse(stored) as SessionSummary;
      }
      if (!summary) {
        try {
          summary = { ...buildOpenCodeSession(id, readRows(entry, id), { textLimit: SUMMARY_TEXT_CHARS }).session.summary };
        } catch {
          continue;
        }
        delete summary.truncatedEvents;
        summaryIndex.put(key, fp, JSON.stringify(summary));
      }
      summaries.set(key, { key: fp, summary });
      const lastMs = Math.max(root.time_updated ?? 0, Date.parse(summary.endedAt ?? "") || 0);
      out.push({ summary, lastMs, where: `${entry.file} (${id})` });
    }
  }
  return out;
}

/** One OpenCode session with full texts (up to the text limit). */
export async function getOpenCodeSession(
  id: string,
  textLimit = limits().maxTextChars,
): Promise<{ session: ParsedSession; lastMs: number } | undefined> {
  const hit = await locate(id);
  if (!hit) return undefined;
  const unlimited = textLimit === Infinity;
  const cached = cache.get(hit.key);
  if (!unlimited && cached?.key === hit.fp) {
    cache.delete(hit.key);
    cache.set(hit.key, cached); // most recently used
    return { session: cached.session, lastMs: lastMsOf(hit.entry, id) };
  }
  const { session, approxBytes } = buildOpenCodeSession(id, readRows(hit.entry, id), { textLimit });
  if (unlimited) return { session, lastMs: lastMsOf(hit.entry, id) };
  cache.delete(hit.key);
  cache.set(hit.key, { key: hit.fp, session, bytes: approxBytes });
  let total = 0;
  for (const v of cache.values()) total += v.bytes;
  for (const [k, v] of cache) {
    if (total <= limits().cacheBytes / 2 || k === hit.key) break;
    cache.delete(k);
    total -= v.bytes;
  }
  return { session, lastMs: lastMsOf(hit.entry, id) };
}

function lastMsOf(entry: OcDb, id: string) {
  let last = entry.roots.get(id)?.time_updated ?? 0;
  for (const m of entry.fingerprints.get(id)?.matchAll(/:(\d+);/g) ?? []) last = Math.max(last, Number(m[1]));
  return last;
}

/** Fingerprint per OpenCode session, for the live watcher. */
export async function openCodeFingerprints(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const entry of await openAll()) for (const [id, fp] of entry.fingerprints) out.set(id, fp);
  return out;
}

/** Closes all databases (tests). */
export function closeOpenCode() {
  for (const e of dbs.values()) e.db.close();
  dbs.clear();
  cache.clear();
  summaries.clear();
}
