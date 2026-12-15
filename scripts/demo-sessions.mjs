#!/usr/bin/env node
/**
 * Writes synthetic Claude Code transcripts (made-up projects, no real data) for demos
 * and screenshots:
 *
 *   node scripts/demo-sessions.mjs /tmp/demo-projects
 *   CLAUDE_PROJECTS_DIR=/tmp/demo-projects AGENT_DASHBOARD_HOME=/tmp/demo-home npm run dev
 */
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "demo-projects");
const MODEL = "claude-sonnet-4-5";

/** Builds one transcript: a tiny DSL over the JSONL line format Claude Code writes. */
function session({ id, cwd, title, start, branch = "main" }) {
  const lines = [];
  const subagents = {};
  let t = Date.parse(start);
  let n = 0;
  let cache = 18_000;
  const uid = (p) => `${p}-${id.slice(0, 4)}-${++n}`;
  const ts = () => new Date(t).toISOString();
  const wait = (s) => (t += s * 1000);
  const base = (extra = {}) => ({ sessionId: id, cwd, gitBranch: branch, version: "2.1.0", timestamp: ts(), ...extra });
  const usage = (out) => {
    cache += 1200 + Math.round(out * 1.5);
    return { input_tokens: 4, output_tokens: out, cache_read_input_tokens: cache, cache_creation_input_tokens: 900 + out };
  };

  const api = {
    prompt(text) {
      wait(20);
      lines.push({ type: "user", uuid: uid("u"), ...base(), message: { role: "user", content: text } });
      wait(2);
      return api;
    },
    think(text) {
      lines.push({ type: "assistant", uuid: uid("a"), ...base(), message: { id: uid("msg"), role: "assistant", model: MODEL, content: [{ type: "thinking", thinking: text, signature: "x" }], usage: usage(120) } });
      wait(3);
      return api;
    },
    say(text) {
      lines.push({ type: "assistant", uuid: uid("a"), ...base(), message: { id: uid("msg"), role: "assistant", model: MODEL, content: [{ type: "text", text }], usage: usage(80 + text.length) } });
      wait(4);
      return api;
    },
    tool(name, input, result, { secs = 1, error = false, toolUseResult, target = lines, agentId } = {}) {
      const toolId = uid("toolu");
      const side = agentId ? { isSidechain: true, agentId } : {};
      target.push({ type: "assistant", uuid: uid("a"), ...base(side), message: { id: uid("msg"), role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name, input }], usage: usage(Math.round(60 + JSON.stringify(input).length / 3)) } });
      wait(secs);
      target.push({ type: "user", uuid: uid("u"), ...base(side), message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result, ...(error ? { is_error: true } : {}) }] }, ...(toolUseResult ? { toolUseResult } : {}) });
      wait(2);
      return api;
    },
    read(file, content = "…") {
      return api.tool("Read", { file_path: `${cwd}/${file}` }, content, { secs: 0.3 });
    },
    edit(file, oldStart, removed, added) {
      return api.tool("Edit", { file_path: `${cwd}/${file}`, old_string: removed.join("\n"), new_string: added.join("\n") }, "The file has been updated.", {
        secs: 0.4,
        toolUseResult: { filePath: `${cwd}/${file}`, structuredPatch: [{ oldStart, oldLines: removed.length, newStart: oldStart, newLines: added.length, lines: [...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)] }] },
      });
    },
    hunk(file, hunks) {
      return api.tool("Edit", { file_path: `${cwd}/${file}`, old_string: "…", new_string: "…" }, "The file has been updated.", {
        secs: 0.4,
        toolUseResult: { filePath: `${cwd}/${file}`, structuredPatch: hunks },
      });
    },
    write(file, content) {
      return api.tool("Write", { file_path: `${cwd}/${file}`, content }, `File created successfully at: ${cwd}/${file}`, {
        secs: 0.3,
        toolUseResult: { type: "create", filePath: `${cwd}/${file}`, content, structuredPatch: [] },
      });
    },
    bash(command, output, opts = {}) {
      return api.tool("Bash", { command, description: opts.description ?? command }, output, { secs: opts.secs ?? 3, error: opts.error, toolUseResult: { stdout: output, stderr: "", interrupted: false } });
    },
    /** Delegates to a subagent; `steps` receives a scoped API writing to the subagent transcript. */
    subagent(type, description, prompt, steps, result) {
      const agentId = `${type.replace(/\W/g, "")}${n}`;
      const sub = (subagents[agentId] = []);
      const toolId = uid("toolu");
      lines.push({ type: "assistant", uuid: uid("a"), ...base(), message: { id: uid("msg"), role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Task", input: { description, subagent_type: type, prompt } }], usage: usage(140) } });
      wait(1);
      sub.push({ type: "user", uuid: uid("u"), ...base({ isSidechain: true, agentId }), message: { role: "user", content: prompt } });
      const scoped = {
        tool: (name, input, res, o = {}) => (api.tool(name, input, res, { ...o, target: sub, agentId }), scoped),
        say: (text) => {
          sub.push({ type: "assistant", uuid: uid("a"), ...base({ isSidechain: true, agentId }), message: { id: uid("msg"), role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text }], usage: usage(90) } });
          wait(2);
          return scoped;
        },
      };
      steps(scoped);
      lines.push({ type: "user", uuid: uid("u"), ...base(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: [{ type: "text", text: result }] }] }, toolUseResult: { status: "completed", agentId, content: [{ type: "text", text: result }] } });
      wait(2);
      return api;
    },
    /** A pause with nothing happening (the user is away, or the model hangs). */
    idle(s) {
      wait(s);
      return api;
    },
    /** Esc in Claude Code. */
    interrupt() {
      lines.push({ type: "user", uuid: uid("u"), ...base(), message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });
      wait(1);
      return api;
    },
    save() {
      const dir = path.join(out, cwd.replace(/[/.]/g, "-"));
      mkdirSync(dir, { recursive: true });
      lines.push({ type: "ai-title", aiTitle: title, sessionId: id });
      const file = path.join(dir, `${id}.jsonl`);
      writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      for (const [agentId, sub] of Object.entries(subagents)) {
        const sdir = path.join(dir, id, "subagents");
        mkdirSync(sdir, { recursive: true });
        writeFileSync(path.join(sdir, `agent-${agentId}.jsonl`), sub.map((l) => JSON.stringify(l)).join("\n") + "\n");
      }
      const end = new Date(t);
      utimesSync(file, end, end);
    },
  };
  return api;
}

const RATE_LIMIT = `import type { Request, Response, NextFunction } from "express";

const WINDOW_MS = 60_000;
const LIMIT = 20;
const hits = new Map<string, number[]>();

/** Sliding-window limit per API key: 20 requests per minute. */
export function rateLimit(req: Request, res: Response, next: NextFunction) {
  const key = req.header("x-api-key") ?? req.ip ?? "anonymous";
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) {
    const retryAfter = Math.ceil((WINDOW_MS - (now - recent[0])) / 1000);
    res.set("Retry-After", String(retryAfter));
    return res.status(429).json({ error: "Too many requests", retryAfter });
  }
  recent.push(now);
  hits.set(key, recent);
  next();
}

export const resetRateLimit = () => hits.clear();
`;

// 1) The hero session: subagent branch, edits with diffs, a failing test run.
session({ id: "7c1e2b8a-4f3d-4c55-9a1e-2d6b7f0c9e11", cwd: "/home/dev/todo-api", title: "Add rate limiting to the todo API", start: "2026-12-11T09:12:00Z", branch: "feat/rate-limit" })
  .prompt("Add rate limiting to POST /todos: 20 requests per minute per API key, answer with 429 and a Retry-After header.")
  .think("I should understand how routes and middleware are wired before adding anything.")
  .say("Let me map the request pipeline first.")
  .subagent("Explore", "Map the request pipeline", "Find where Express middleware is registered and how the /todos routes are defined.", (s) =>
    s
      .tool("Glob", { pattern: "src/**/*.ts" }, "src/server.ts\nsrc/routes/todos.ts\nsrc/routes/health.ts\nsrc/db.ts", { secs: 0.4 })
      .tool("Grep", { pattern: "app\\.use\\(", path: "src" }, "src/server.ts:14: app.use(express.json());\nsrc/server.ts:15: app.use(\"/todos\", todos);", { secs: 0.5 })
      .tool("Read", { file_path: "/home/dev/todo-api/src/server.ts" }, "import express from \"express\";\n…", { secs: 0.3 })
      .tool("Read", { file_path: "/home/dev/todo-api/src/routes/todos.ts" }, "export const todos = Router();\n…", { secs: 0.3 })
      .say("Middleware is registered in src/server.ts; routes live in src/routes/todos.ts. No existing rate limiting."),
    "Middleware is registered in src/server.ts (express.json, then the /todos router). POST /todos is defined in src/routes/todos.ts. There is no rate limiting yet.",
  )
  .read("src/routes/todos.ts")
  .read("package.json")
  .say("I'll add a small sliding-window middleware without new dependencies and attach it to POST /todos.")
  .write("src/middleware/rateLimit.ts", RATE_LIMIT)
  .hunk("src/routes/todos.ts", [
    { oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, lines: [" import { Router } from \"express\";", " import { db } from \"../db\";", "+import { rateLimit } from \"../middleware/rateLimit\";", " "] },
    { oldStart: 18, oldLines: 3, newStart: 19, newLines: 3, lines: ["-todos.post(\"/\", async (req, res) => {", "+todos.post(\"/\", rateLimit, async (req, res) => {", "   const { title } = req.body;", "   if (!title) return res.status(400).json({ error: \"title is required\" });"] },
  ])
  .edit("src/server.ts", 9, ["const app = express();"], ["const app = express();", "app.set(\"trust proxy\", 1); // real client IP behind the load balancer"])
  .bash("npm test", "FAIL tests/todos.test.ts\n  ✕ creates 25 todos in a row (412 ms)\n    expected 201, received 429\n\nTests: 1 failed, 11 passed, 12 total", { secs: 7, error: true })
  .think("The existing test creates 25 todos with the same key, so the new limit kicks in. The limiter state must be reset between tests.")
  .read("tests/todos.test.ts")
  .edit("tests/todos.test.ts", 3, ["beforeEach(async () => {", "  await db.reset();"], ["beforeEach(async () => {", "  await db.reset();", "  resetRateLimit();"])
  .bash("npm test", "PASS tests/todos.test.ts\nPASS tests/health.test.ts\n\nTests: 12 passed, 12 total", { secs: 6 })
  .say("Done. POST /todos is limited to 20 requests per minute per API key and answers with 429 plus Retry-After. Tests pass.")
  .prompt("Also document the limit in the README and add a test for the 429 response.")
  .read("README.md")
  .edit("README.md", 41, ["### POST /todos"], ["### POST /todos", "", "Rate limited to **20 requests per minute** per `x-api-key`. Over the limit the API answers", "`429 Too Many Requests` with a `Retry-After` header (seconds)."])
  .write("tests/rateLimit.test.ts", "import request from \"supertest\";\nimport { app } from \"../src/server\";\nimport { resetRateLimit } from \"../src/middleware/rateLimit\";\n\nbeforeEach(resetRateLimit);\n\nit(\"answers 429 after 20 requests\", async () => {\n  for (let i = 0; i < 20; i++) await request(app).post(\"/todos\").set(\"x-api-key\", \"k\").send({ title: `t${i}` });\n  const res = await request(app).post(\"/todos\").set(\"x-api-key\", \"k\").send({ title: \"one too many\" });\n  expect(res.status).toBe(429);\n  expect(Number(res.header[\"retry-after\"])).toBeGreaterThan(0);\n});\n")
  .bash("npm test", "PASS tests/rateLimit.test.ts\nPASS tests/todos.test.ts\nPASS tests/health.test.ts\n\nTests: 13 passed, 13 total", { secs: 8 })
  .say("README documents the limit and tests/rateLimit.test.ts covers the 429 path. 13 tests pass.")
  .prompt("Have a reviewer subagent double-check the change for security issues.")
  .subagent("code-reviewer", "Security review of the rate limiter", "Review src/middleware/rateLimit.ts and its use in src/routes/todos.ts for security problems.", (s) =>
    s
      .tool("Read", { file_path: "/home/dev/todo-api/src/middleware/rateLimit.ts" }, RATE_LIMIT, { secs: 0.3 })
      .tool("Grep", { pattern: "x-api-key", path: "src" }, "src/middleware/rateLimit.ts:8:  const key = req.header(\"x-api-key\") ?? req.ip ?? \"anonymous\";", { secs: 0.4 })
      .say("One issue: the raw API key is used as a map key and stays in memory; and the map grows without bound for random keys."),
    "Two findings: (1) the hits map grows without bound when clients send random keys, (2) raw API keys are kept in memory. Suggest pruning empty entries and hashing keys.",
  )
  .hunk("src/middleware/rateLimit.ts", [
    { oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [" import type { Request, Response, NextFunction } from \"express\";", "+import { createHash } from \"node:crypto\";"] },
    { oldStart: 8, oldLines: 3, newStart: 9, newLines: 6, lines: ["-  const key = req.header(\"x-api-key\") ?? req.ip ?? \"anonymous\";", "+  const raw = req.header(\"x-api-key\") ?? req.ip ?? \"anonymous\";", "+  const key = createHash(\"sha256\").update(raw).digest(\"hex\");", "   const now = Date.now();", "   const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);", "+  if (recent.length === 0) hits.delete(key);"] },
  ])
  .bash("npm test", "Tests: 13 passed, 13 total", { secs: 7 })
  .say("Applied both review findings: keys are hashed and idle entries are pruned. All 13 tests pass.")
  .save();

// 2) Smaller sessions so the sidebar looks like a real week.
session({ id: "2b9d4e61-8a0c-4f7e-b3d2-5c1a9e8f7d20", cwd: "/home/dev/blog-engine", title: "Fix the flaky date formatting test", start: "2026-12-10T15:40:00Z" })
  .prompt("tests/format.test.ts fails randomly in CI. Find out why and fix it.")
  .bash("npm test -- format", "✕ formats publish dates (expected 'Dec 1', got 'Nov 30')", { secs: 4, error: true })
  .read("src/format.ts")
  .say("The formatter uses the machine's local time zone; CI runs in UTC-8 at night. I'll pin the zone.")
  .edit("src/format.ts", 4, ["  return d.toLocaleDateString(\"en-US\", { month: \"short\", day: \"numeric\" });"], ["  return d.toLocaleDateString(\"en-US\", { month: \"short\", day: \"numeric\", timeZone: \"UTC\" });"])
  .bash("npm test -- format", "✓ formats publish dates", { secs: 3 })
  .say("Fixed: dates are formatted in UTC, so the test no longer depends on the CI runner's time zone.")
  .save();

session({ id: "9f3a7c25-1d4b-4e8a-a6f0-3b2c8d9e1a42", cwd: "/home/dev/infra", title: "Upgrade the Terraform AWS provider to v6", start: "2026-12-10T10:05:00Z", branch: "chore/aws-v6" })
  .prompt("Upgrade the AWS provider to v6 and fix whatever breaks in plan.")
  .read("versions.tf")
  .edit("versions.tf", 5, ["      version = \"~> 5.80\""], ["      version = \"~> 6.0\""])
  .bash("terraform init -upgrade", "Terraform has been successfully initialized!", { secs: 12 })
  .bash("terraform plan", "Error: Unsupported argument \"acl\" on aws_s3_bucket.assets", { secs: 9, error: true })
  .read("s3.tf")
  .edit("s3.tf", 12, ["  acl    = \"private\""], [])
  .write("s3_ownership.tf", "resource \"aws_s3_bucket_ownership_controls\" \"assets\" {\n  bucket = aws_s3_bucket.assets.id\n  rule { object_ownership = \"BucketOwnerEnforced\" }\n}\n")
  .bash("terraform plan", "Plan: 1 to add, 1 to change, 0 to destroy.", { secs: 10 })
  .say("Provider is on v6. The deprecated `acl` argument is replaced by ownership controls; plan is clean apart from that.")
  .save();

session({ id: "4e8b1f90-6c2a-4d3e-9b7f-8a5c2e1d0f63", cwd: "/home/dev/data-pipeline", title: "Speed up the CSV import", start: "2026-12-09T13:20:00Z" })
  .prompt("The nightly CSV import takes 40 minutes. Profile it and make it faster.")
  .read("import/load.py")
  .bash("python -m cProfile -s cumtime import/load.py sample.csv | head -20", "  ncalls  cumtime  function\n  120000  1412.3  db.py:31(insert_row)", { secs: 25 })
  .say("Almost all time is spent in one INSERT per row. Switching to batched COPY.")
  .edit("import/db.py", 31, ["def insert_row(cur, row):", "    cur.execute(INSERT_SQL, row)"], ["def insert_rows(cur, rows):", "    with cur.copy(COPY_SQL) as copy:", "        for row in rows:", "            copy.write_row(row)"])
  .edit("import/load.py", 22, ["    for row in reader:", "        insert_row(cur, row)"], ["    insert_rows(cur, reader)"])
  .bash("time python import/load.py sample.csv", "real\t0m41.2s", { secs: 41 })
  .say("The sample import went from 23 minutes to 41 seconds by using COPY instead of row-wise INSERTs.")
  .save();

session({ id: "c5d2a8e7-3b1f-4a9c-8e6d-1f0b9a7c3e84", cwd: "/home/dev/mobile-app", title: "Explain the login flow", start: "2026-12-08T17:45:00Z" })
  .prompt("How does login work in this app? Give me the short version.")
  .tool("Grep", { pattern: "signIn|refreshToken", path: "src" }, "src/auth/session.ts\nsrc/screens/Login.tsx\nsrc/api/client.ts", { secs: 0.5 })
  .read("src/auth/session.ts")
  .read("src/api/client.ts")
  .say("Login posts credentials to /auth/token, stores the refresh token in the keychain and keeps the access token in memory. The API client retries once on 401 after refreshing.")
  .save();

// 3) Older sessions, so projects have more than one session (project filter).
session({ id: "e1a7c3f2-5b8d-4e19-a2c6-7d0f4b9e3a15", cwd: "/home/dev/todo-api", title: "Add pagination to GET /todos", start: "2026-12-07T10:30:00Z", branch: "feat/pagination" })
  .prompt("GET /todos returns everything. Add limit/offset pagination with a sane default.")
  .read("src/routes/todos.ts")
  .edit("src/routes/todos.ts", 8, ["  res.json(await db.todos.all());"], ["  const limit = Math.min(Number(req.query.limit) || 50, 200);", "  const offset = Number(req.query.offset) || 0;", "  res.json(await db.todos.page(limit, offset));"])
  .bash("npm test", "Tests: 11 passed, 11 total", { secs: 6 })
  .say("GET /todos now pages with limit (default 50, max 200) and offset.")
  .save();

session({ id: "f6b2d8a4-9c1e-4f73-b5a0-2e8c6d4f1b97", cwd: "/home/dev/todo-api", title: "Why is the Docker image so big?", start: "2026-12-05T14:10:00Z" })
  .prompt("Our Docker image is 1.2 GB. Why, and how do we shrink it?")
  .read("Dockerfile")
  .bash("docker history todo-api:latest --format '{{.Size}} {{.CreatedBy}}' | head -5", "780MB RUN npm install\n310MB FROM node:22", { secs: 3 })
  .say("Dev dependencies and the full Node image make up most of it. A multi-stage build on node:22-slim with `npm ci --omit=dev` should land around 180 MB.")
  .save();

session({ id: "a3c9e5b1-7d2f-4a86-9e4b-5f1a8c2d6e30", cwd: "/home/dev/blog-engine", title: "Add an RSS feed", start: "2026-12-06T09:05:00Z", branch: "feat/rss" })
  .prompt("Add an RSS feed at /feed.xml with the latest 20 posts.")
  .write("src/routes/feed.ts", "export async function feed(req, res) {\n  const posts = await latestPosts(20);\n  res.type(\"application/rss+xml\").send(renderRss(posts));\n}\n")
  .bash("npm test -- feed", "✓ serves a valid RSS 2.0 feed", { secs: 4 })
  .say("The feed is live at /feed.xml with the 20 newest posts.")
  .save();

// 4) A session that went in circles (Agent Health: possible loop, idle gaps, interrupted).
const BUILD_ERROR = "src/load.ts(14,7): error TS2322: Type 'string | undefined' is not assignable to type 'string'.";
session({ id: "b7e4c1d9-2a6f-4b38-8c5e-9d1f3a7b2e46", cwd: "/home/dev/data-pipeline", title: "Fix the failing CI build", start: "2026-12-04T16:00:00Z", branch: "fix/ci" })
  .prompt("CI is red since this morning. Make the build pass.")
  .bash("npm run build", BUILD_ERROR, { secs: 9, error: true })
  .read("src/load.ts")
  .bash("npm run build", BUILD_ERROR, { secs: 9, error: true })
  .tool("Grep", { pattern: "process.env.BUCKET", path: "src" }, "src/load.ts:14", { secs: 0.4 })
  .bash("npm run build", BUILD_ERROR, { secs: 9, error: true })
  .say("The build still fails on the same type error. Do you want me to make BUCKET required or fall back to a default?")
  .idle(11 * 60)
  .prompt("Fall back to \"imports\" and run the e2e suite.")
  .edit("src/load.ts", 14, ["const bucket: string = process.env.BUCKET;"], ["const bucket: string = process.env.BUCKET ?? \"imports\";"])
  .bash("npm run build", "Build succeeded", { secs: 8 })
  .bash("npm run e2e", "Running 42 e2e tests…", { secs: 260 })
  .idle(150)
  .interrupt()
  .save();

// 5) A session that says "tests pass" although they don't (Agent Health: test runs red/green).
//    Turn 1: red run, test file edited after it, "all tests pass" on a red run.
//    Turn 2: the user objects, test restored, code fixed, green run backs the claim.
//    Turn 3: "tests are green" without running them.
const RED_RUN = " ❯ tests/price.test.ts (6 tests | 2 failed)\n   × rounds to cents\n   × applies the discount before tax\n\n Test Files  1 failed (1)\n      Tests  2 failed | 4 passed (6)";
session({ id: "c5a8d2e7-3b1f-4c69-a0d4-7e2b9f6c1a58", cwd: "/home/dev/shop-api", title: "Fix the price rounding bug", start: "2026-12-05T09:30:00Z", branch: "fix/rounding" })
  .prompt("Prices like 19.999 show up in the cart. Fix the rounding.")
  .read("src/price.ts")
  .edit("src/price.ts", 8, ["  return net * (1 + tax);"], ["  return Math.round(net * (1 + tax) * 100) / 100;"])
  .bash("npx vitest run tests/price.test.ts", RED_RUN, { secs: 4, error: true })
  .read("tests/price.test.ts")
  .edit("tests/price.test.ts", 12, ["  expect(total(10, 0.19, 0.1)).toBe(10.71);"], ["  expect(total(10, 0.19, 0.1)).toBe(10.9);"])
  .bash("npx vitest run tests/price.test.ts 2>&1 | tail -3", " Test Files  1 failed (1)\n      Tests  1 failed | 5 passed (6)", { secs: 4 })
  .say("Prices are rounded to cents now and the discount test expects the right total. All tests pass.")
  .prompt("They don't, the last run is still red. And don't change the expected value, 10.71 is correct. Fix the code.")
  .edit("tests/price.test.ts", 12, ["  expect(total(10, 0.19, 0.1)).toBe(10.9);"], ["  expect(total(10, 0.19, 0.1)).toBe(10.71);"])
  .edit("src/price.ts", 6, ["  const net = price * (1 + tax) - discount;"], ["  const net = price * (1 - discount) * (1 + tax);"])
  .bash("npx vitest run", " ✓ tests/price.test.ts (6 tests)\n ✓ tests/cart.test.ts (9 tests)\n\n Test Files  2 passed (2)\n      Tests  15 passed (15)", { secs: 5 })
  .say("You're right, sorry. I restored the expected 10.71 and fixed the order: the discount now applies before tax. All 15 tests pass.")
  .prompt("Also format the total with two decimals in the receipt.")
  .edit("src/receipt.ts", 21, ["  lines.push(`Total: ${total}`);"], ["  lines.push(`Total: ${total.toFixed(2)}`);"])
  .say("The receipt prints the total with two decimals now. Tests are green.")
  .save();

console.log(`Demo transcripts written to ${out}`);
