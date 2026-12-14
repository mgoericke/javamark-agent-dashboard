#!/usr/bin/env node
/**
 * Writes a large synthetic ~/.claude/projects tree to test memory limits:
 * many sessions, a few huge transcripts with api-request-blob lines and
 * multi-megabyte tool outputs, one session with thousands of events, and one
 * transcript with a single giant line.
 *
 *   node scripts/stress-sessions.mjs /tmp/stress-projects [sessions=500] [hugeMB=600]
 *
 * Everything is made up; nothing comes from a real session.
 */
import { createWriteStream, mkdirSync, utimesSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "stress-projects");
const SESSIONS = Number(process.argv[3] ?? 500);
const HUGE_MB = Number(process.argv[4] ?? 600);
const MODEL = "claude-sonnet-4-5";
const T0 = Date.parse("2026-11-01T08:00:00Z");

const filler = (n, seed = "x") => {
  const unit = `${seed} lorem ipsum dolor sit amet, consectetur adipiscing elit `;
  return unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
};

async function writeSession(file, id, cwd, { turns, toolsPerTurn, outputBytes, blobEvery = 0, blobBytes = 0, giantLineBytes = 0, editEvery = 0 }) {
  const ws = createWriteStream(file);
  let t = T0 + Math.floor(Math.random() * 30) * 86_400_000;
  let n = 0;
  const w = async (o) => {
    if (!ws.write(JSON.stringify(o) + "\n")) await once(ws, "drain");
  };
  const base = () => ({ sessionId: id, cwd, gitBranch: "main", version: "2.1.0", timestamp: new Date((t += 1500)).toISOString() });
  const usage = { input_tokens: 4, output_tokens: 120, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 800 };
  const big = filler(outputBytes, "out");
  const blob = blobBytes ? filler(blobBytes, "blob") : "";
  for (let turn = 0; turn < turns; turn++) {
    await w({ type: "user", uuid: `u${++n}`, ...base(), message: { role: "user", content: `Turn ${turn}: refactor module ${turn % 17} and run the tests` } });
    for (let k = 0; k < toolsPerTurn; k++) {
      const tid = `toolu_${id.slice(0, 6)}_${++n}`;
      if (blobEvery && n % blobEvery === 0) {
        await w({ type: "api-request-blob", sessionId: id, hash: `h${n}`, message: { body: blob } });
      }
      const edit = editEvery && k % editEvery === editEvery - 1;
      const input = edit
        ? { file_path: `${cwd}/src/m${(turn * 7 + k) % 60}.ts`, old_string: `const v${turn} = ${k};\nexport default v${turn};`, new_string: `const v${turn} = ${k + 1};\nexport default v${turn};` }
        : k % 3
          ? { file_path: `${cwd}/src/m${k}.ts` }
          : { command: "npm test" };
      await w({ type: "assistant", uuid: `a${++n}`, ...base(), message: { id: `msg${n}`, role: "assistant", model: MODEL, content: [{ type: "tool_use", id: tid, name: edit ? "Edit" : k % 3 ? "Read" : "Bash", input }], usage } });
      await w({ type: "user", uuid: `u${++n}`, ...base(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content: big }] }, toolUseResult: { stdout: big } });
    }
    if (giantLineBytes && turn === 1) {
      const tid = `toolu_giant_${++n}`;
      await w({ type: "assistant", uuid: `a${++n}`, ...base(), message: { id: `msg${n}`, role: "assistant", model: MODEL, content: [{ type: "tool_use", id: tid, name: "Bash", input: { command: "cat huge.log" } }], usage } });
      // One line far bigger than anything worth parsing.
      // Written in chunks: the line is longer than a JavaScript string may be.
      const head = JSON.stringify({ type: "user", uuid: `u${++n}`, ...base(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content: "@@" }] } });
      const [pre, post] = head.split('"@@"');
      ws.write(pre + '"');
      const chunk = filler(8 << 20, "giant");
      for (let left = giantLineBytes; left > 0; left -= chunk.length) {
        if (!ws.write(chunk.slice(0, Math.min(left, chunk.length)))) await once(ws, "drain");
      }
      if (!ws.write('"' + post + "\n")) await once(ws, "drain");
    }
    await w({ type: "assistant", uuid: `a${++n}`, ...base(), message: { id: `msg${n}`, role: "assistant", model: MODEL, content: [{ type: "text", text: `Done with turn ${turn}.` }], usage } });
  }
  ws.end();
  await once(ws, "finish");
  const mt = new Date(t);
  utimesSync(file, mt, mt);
}

const hex = (i) => i.toString(16).padStart(8, "0");
const uuid = (i) => `${hex(i)}-5e55-4a1e-9c00-${hex(i * 7919).padStart(12, "0")}`;

let written = 0;
for (let i = 0; i < SESSIONS; i++) {
  const project = `-home-dev-stress-project-${i % 25}`;
  const dir = path.join(out, project);
  mkdirSync(dir, { recursive: true });
  const id = uuid(i + 1);
  await writeSession(path.join(dir, `${id}.jsonl`), id, `/home/dev/stress/project-${i % 25}`, {
    turns: 10 + (i % 40),
    toolsPerTurn: 4,
    outputBytes: 2_000 + (i % 10) * 3_000,
  });
  written++;
}

// Huge transcripts: lots of api-request-blob lines (1.3 MB each) and 3 MB tool outputs.
const huge = [
  { turns: Math.round(HUGE_MB / 30), toolsPerTurn: 4, outputBytes: 3_000_000, blobEvery: 3, blobBytes: 1_300_000 },
  { turns: Math.round(HUGE_MB / 30), toolsPerTurn: 4, outputBytes: 3_000_000, blobEvery: 3, blobBytes: 1_300_000 },
];
for (const [k, opts] of huge.entries()) {
  const dir = path.join(out, "-home-dev-stress-huge");
  mkdirSync(dir, { recursive: true });
  const id = uuid(900_000 + k);
  await writeSession(path.join(dir, `${id}.jsonl`), id, "/home/dev/stress/huge", opts);
  written++;
}
// A long session: thousands of events (big graph and timeline), modest file size.
{
  const dir = path.join(out, "-home-dev-stress-long");
  mkdirSync(dir, { recursive: true });
  const id = uuid(950_000);
  await writeSession(path.join(dir, `${id}.jsonl`), id, "/home/dev/stress/long", {
    turns: 400, toolsPerTurn: 8, outputBytes: 6_000, editEvery: 4,
  });
  written++;
}
// A transcript with one 600 MB line (above V8's maximum string length).
{
  const dir = path.join(out, "-home-dev-stress-huge");
  const id = uuid(990_000);
  await writeSession(path.join(dir, `${id}.jsonl`), id, "/home/dev/stress/huge", {
    turns: 3, toolsPerTurn: 1, outputBytes: 1000, giantLineBytes: 600_000_000,
  });
  written++;
}
console.log(`${written} stress transcripts written to ${out}`);
