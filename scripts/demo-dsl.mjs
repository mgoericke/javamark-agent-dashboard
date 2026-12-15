/**
 * A tiny DSL over the JSONL line format Claude Code writes, for synthetic demo
 * transcripts (made-up projects, no real data). Used by demo-sessions.mjs and
 * demo-live.mjs.
 */
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

const MODEL = "claude-sonnet-4-5";

/** Builds one transcript: a tiny DSL over the JSONL line format Claude Code writes. */
export function session({ id, cwd, title, start, branch = "main", out, model = MODEL }) {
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
      lines.push({ type: "assistant", uuid: uid("a"), ...base(), message: { id: uid("msg"), role: "assistant", model, content: [{ type: "thinking", thinking: text, signature: "x" }], usage: usage(120) } });
      wait(3);
      return api;
    },
    say(text) {
      lines.push({ type: "assistant", uuid: uid("a"), ...base(), message: { id: uid("msg"), role: "assistant", model, content: [{ type: "text", text }], usage: usage(80 + text.length) } });
      wait(4);
      return api;
    },
    tool(name, input, result, { secs = 1, error = false, toolUseResult, target = lines, agentId } = {}) {
      const toolId = uid("toolu");
      const side = agentId ? { isSidechain: true, agentId } : {};
      target.push({ type: "assistant", uuid: uid("a"), ...base(side), message: { id: uid("msg"), role: "assistant", model, content: [{ type: "tool_use", id: toolId, name, input }], usage: usage(Math.round(60 + JSON.stringify(input).length / 3)) } });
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
      lines.push({ type: "assistant", uuid: uid("a"), ...base(), message: { id: uid("msg"), role: "assistant", model, content: [{ type: "tool_use", id: toolId, name: "Task", input: { description, subagent_type: type, prompt } }], usage: usage(140) } });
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
    /** Lines written so far (main transcript) and per subagent, for streaming them live (demo-live.mjs). */
    data() {
      return { lines, subagents, title, dir: path.join(out, cwd.replace(/[/.]/g, "-")), end: t };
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
