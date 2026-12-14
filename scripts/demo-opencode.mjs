#!/usr/bin/env node
/**
 * Writes a synthetic OpenCode database (1.x layout, made-up project, no real data) for
 * demos and screenshots:
 *
 *   node scripts/demo-opencode.mjs /tmp/demo-opencode
 *   OPENCODE_DATA_DIR=/tmp/demo-opencode npm run dev
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const out = path.resolve(process.argv[2] ?? "demo-opencode");
mkdirSync(out, { recursive: true });
const file = path.join(out, "opencode.db");
for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });

const db = new DatabaseSync(file);
db.exec(`
  CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, slug TEXT NOT NULL,
    directory TEXT NOT NULL, title TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
  CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
`);
const insSession = db.prepare("INSERT INTO session VALUES (?, 'prj_demo', ?, ?, ?, ?, '1.19.6', ?, ?)");
const insMessage = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)");
const insPart = db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)");

let n = 0;
const id = (p) => `${p}_${String(++n).padStart(6, "0")}demo`;
const MODEL = { modelID: "claude-sonnet-4-5", providerID: "anthropic" };

/** One session tree written as OpenCode 1.x rows. */
function session({ cwd, title, start, parent, agent = "build" }) {
  const sid = id("ses");
  let t = Date.parse(start);
  const first = t;
  let cache = 12_000;
  const wait = (s) => (t += s * 1000);
  let msg;
  const api = {
    id: sid,
    now: () => t,
    prompt(text) {
      const mid = id("msg");
      insMessage.run(mid, sid, t, t, JSON.stringify({ role: "user", time: { created: t }, agent, model: MODEL }));
      insPart.run(id("prt"), mid, sid, t, t, JSON.stringify({ type: "text", text }));
      wait(2);
      return api;
    },
    reply(fn) {
      msg = id("msg");
      const created = t;
      fn();
      cache += 1500;
      insMessage.run(msg, sid, created, t, JSON.stringify({
        role: "assistant", time: { created, completed: t }, ...MODEL, mode: agent, agent,
        path: { cwd, root: cwd }, cost: 0.004 + Math.random() * 0.02,
        tokens: { input: 40 + Math.round(Math.random() * 200), output: 300 + Math.round(Math.random() * 900), reasoning: 120, cache: { read: cache, write: 800 } },
      }));
      wait(1);
      return api;
    },
    text(text) {
      insPart.run(id("prt"), msg, sid, t, t, JSON.stringify({ type: "text", text, time: { start: t, end: t } }));
      wait(2);
    },
    think(text) {
      insPart.run(id("prt"), msg, sid, t, t, JSON.stringify({ type: "reasoning", text, time: { start: t, end: t + 1000 } }));
      wait(2);
    },
    tool(tool, input, output, { seconds = 1, error = false, metadata = {} } = {}) {
      const start = t;
      wait(seconds);
      const state = error
        ? { status: "error", input, error: output, time: { start, end: t } }
        : { status: "completed", input, output, title: tool, metadata, time: { start, end: t } };
      insPart.run(id("prt"), msg, sid, start, t, JSON.stringify({ type: "tool", callID: id("call"), tool, state }));
      wait(1);
    },
    edit(file, before, after) {
      const patch = `Index: ${file}\n===\n--- ${file}\n+++ ${file}\n@@ -1,3 +1,3 @@\n ${before[0]}\n-${before[1]}\n+${after}\n ${before[2]}\n`;
      api.tool("edit", { filePath: path.join(cwd, file), oldString: before[1], newString: after }, "Edit applied successfully.", {
        metadata: { diff: patch, filediff: { file: path.join(cwd, file), patch, additions: 1, deletions: 1 } },
      });
    },
    done() {
      insSession.run(sid, parent ?? null, sid.slice(4, 12), cwd, title, first, t);
      return t;
    },
  };
  return api;
}

const cwd = "/Users/demo/projects/todo-api";
const main = session({ cwd, title: "Add due dates to todos", start: "2026-12-14T09:12:00Z" });
main.prompt("Todos need an optional due date. Add it to the model, the API and the tests.");
let child;
main.reply(() => {
  main.think("I should look at the model and the routes first, then the tests.");
  main.tool("glob", { pattern: "src/**/*.ts" }, "src/model.ts\nsrc/routes.ts\nsrc/db.ts\ntest/routes.test.ts");
  main.tool("read", { filePath: `${cwd}/src/model.ts` }, "export interface Todo {\n  id: string;\n  title: string;\n  done: boolean;\n}");
  child = session({ cwd, title: "Find todo serializers (@explore subagent)", start: new Date(main.now() + 2000).toISOString(), parent: main.id, agent: "explore" });
  main.tool("task", { subagent_type: "explore", description: "Find serializers", prompt: "Find every place that serializes a Todo to JSON." },
    "Two places: src/routes.ts (toJson) and src/db.ts (rowToTodo).", { seconds: 9, metadata: {} });
  main.edit("src/model.ts", ["  title: string;", "  done: boolean;", "}"], "  done: boolean;\n  dueDate?: string;");
  main.edit("src/routes.ts", ["function toJson(t: Todo) {", "  return { id: t.id, title: t.title, done: t.done };", "}"], "  return { id: t.id, title: t.title, done: t.done, dueDate: t.dueDate ?? null };");
  main.tool("bash", { command: "npm test" }, "FAIL test/routes.test.ts\n  expected dueDate to be null", { seconds: 6, error: true });
  main.tool("write", { filePath: `${cwd}/test/due-date.test.ts`, content: "import { toJson } from '../src/routes';\n\ntest('dueDate defaults to null', () => {\n  expect(toJson({ id: '1', title: 'x', done: false }).dueDate).toBeNull();\n});\n" },
    "Wrote file successfully.", { metadata: { exists: false } });
  main.tool("bash", { command: "npm test" }, "PASS test/routes.test.ts\nPASS test/due-date.test.ts\n\nTests: 14 passed", { seconds: 5 });
  main.text("Todos now have an optional `dueDate`. The model, the JSON output and the tests are updated; all 14 tests pass.");
});
main.prompt("Also sort GET /todos by due date.");
main.reply(() => {
  main.edit("src/routes.ts", ["router.get('/todos', (req, res) => {", "  res.json(db.all().map(toJson));", "});"], "  res.json(db.all().sort(byDueDate).map(toJson));");
  main.tool("bash", { command: "npm test" }, "Tests: 15 passed", { seconds: 4 });
  main.text("GET /todos is now sorted by due date, todos without one come last.");
});
main.done();

// The subagent's own session (child of the main one).
child.prompt("Find every place that serializes a Todo to JSON.");
child.reply(() => {
  child.tool("grep", { pattern: "title: t.title" }, "src/routes.ts:12\nsrc/db.ts:30");
  child.tool("read", { filePath: `${cwd}/src/db.ts` }, "export function rowToTodo(row) { … }");
  child.text("Two places: src/routes.ts (toJson) and src/db.ts (rowToTodo).");
});
child.done();

const other = session({ cwd: "/Users/demo/projects/blog", title: "Fix broken RSS feed", start: "2026-12-13T16:40:00Z" });
other.prompt("The RSS feed is empty since yesterday. Why?");
other.reply(() => {
  other.tool("webfetch", { url: "http://localhost:4321/rss.xml" }, "<rss><channel></channel></rss>", { seconds: 2 });
  other.tool("grep", { pattern: "getCollection" }, "src/pages/rss.xml.ts:8");
  other.edit("src/pages/rss.xml.ts", ["const posts = await getCollection('blog');", "  .filter((p) => p.data.draft);", "return rss({ items: posts });"], "  .filter((p) => !p.data.draft);");
  other.text("The draft filter was inverted, so only drafts were included. Fixed.");
});
other.done();

db.close();
console.log(`OpenCode demo database: ${file}`);
