/**
 * SQLite persistence for live hook events (node:sqlite, no native build needed).
 * File: AGENT_DASHBOARD_DB or ~/.javamark-agent-dashboard/events.db; ":memory:" for tests.
 */
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SessionEvent } from "../schema";

export interface LiveDb {
  /** Returns the event's new sequence number. */
  upsert(event: SessionEvent): number;
  find(sessionId: string, eventId: string): SessionEvent | undefined;
  list(filter: { sessionId?: string; sinceSeq?: number; limit?: number }): { seq: number; event: SessionEvent }[];
  lastActivity(): Map<string, string>;
  clear(): void;
  /** Cached session summaries, keyed by transcript file and its mtime:size fingerprint. */
  indexGet(file: string, fingerprint: string): string | undefined;
  indexPut(file: string, fingerprint: string, json: string): void;
}

/** Bump when the summary format or calculation changes, so cached summaries are rebuilt. */
const INDEX_VERSION = 10;

export function defaultDbFile(): string {
  const home = process.env.AGENT_DASHBOARD_HOME ?? path.join(os.homedir(), ".javamark-agent-dashboard");
  return process.env.AGENT_DASHBOARD_DB ?? path.join(home, "events.db");
}

export function openLiveDb(file = defaultDbFile()): LiveDb {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS live_events (
      seq        INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      event_id   TEXT NOT NULL,
      kind       TEXT NOT NULL,
      ts         TEXT NOT NULL,
      json       TEXT NOT NULL,
      UNIQUE (session_id, event_id)
    );
    CREATE INDEX IF NOT EXISTS live_events_session ON live_events (session_id, seq);
    CREATE TABLE IF NOT EXISTS session_index (
      file        TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      version     INTEGER NOT NULL,
      json        TEXT NOT NULL
    );
  `);
  const idxGet = db.prepare("SELECT json FROM session_index WHERE file = ? AND fingerprint = ? AND version = ?");
  const idxPut = db.prepare(
    "INSERT INTO session_index (file, fingerprint, version, json) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT (file) DO UPDATE SET fingerprint = excluded.fingerprint, version = excluded.version, json = excluded.json",
  );
  // Re-inserting an event (e.g. a completed tool call) moves it to a new seq so
  // incremental readers (?since=) pick up the update.
  const del = db.prepare("DELETE FROM live_events WHERE session_id = ? AND event_id = ?");
  const ins = db.prepare(
    "INSERT INTO live_events (session_id, event_id, kind, ts, json) VALUES (?, ?, ?, ?, ?)",
  );
  const get = db.prepare("SELECT json FROM live_events WHERE session_id = ? AND event_id = ?");
  const activity = db.prepare(
    "SELECT session_id AS id, MAX(COALESCE(json_extract(json, '$.completedAt'), ts)) AS last FROM live_events GROUP BY session_id",
  );

  return {
    upsert(e) {
      del.run(e.sessionId, e.id);
      return Number(ins.run(e.sessionId, e.id, e.kind, e.timestamp, JSON.stringify(e)).lastInsertRowid);
    },
    find(sessionId, eventId) {
      const row = get.get(sessionId, eventId) as { json: string } | undefined;
      return row ? JSON.parse(row.json) : undefined;
    },
    list({ sessionId, sinceSeq = 0, limit = 5000 }) {
      const rows = (
        sessionId
          ? db
              .prepare("SELECT seq, json FROM live_events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?")
              .all(sessionId, sinceSeq, limit)
          : db.prepare("SELECT seq, json FROM live_events WHERE seq > ? ORDER BY seq LIMIT ?").all(sinceSeq, limit)
      ) as { seq: number; json: string }[];
      return rows.map((r) => ({ seq: r.seq, event: JSON.parse(r.json) }));
    },
    lastActivity() {
      const rows = activity.all() as { id: string; last: string }[];
      return new Map(rows.map((r) => [r.id, r.last]));
    },
    clear() {
      db.exec("DELETE FROM live_events");
    },
    indexGet(file, fingerprint) {
      return (idxGet.get(file, fingerprint, INDEX_VERSION) as { json: string } | undefined)?.json;
    },
    indexPut(file, fingerprint, json) {
      idxPut.run(file, fingerprint, INDEX_VERSION, json);
    },
  };
}
