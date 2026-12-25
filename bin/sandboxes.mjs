import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const digest = value => createHash("sha256").update(value).digest("hex").slice(0, 24);
const maxBytes = 32 * 1024 * 1024;
const list = 'cd "$HOME/.claude/projects" 2>/dev/null || exit 0; find . -mindepth 2 -maxdepth 2 -type f -name "*.jsonl" -printf "%T@ %s %P\\0"';
const read = 'cd "$HOME/.claude/projects" && test -f "$1" && test ! -L "$1" && test ! -L "${1%/*}" && cat -- "$1"';

async function run(args, limit = 1024 * 1024) {
  const { stdout } = await exec("sbx", ["--no-input", ...args], { timeout: 8000, maxBuffer: limit, encoding: "buffer" });
  return stdout;
}

// Treat all sandbox output as untrusted. Only generated names reach the host filesystem.
export function sandboxMirror(names, invoke = run, auto = false) {
  const selected = new Set(names);
  for (const name of selected) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/.test(name)) throw new Error("Invalid --sandbox name");
  }
  const root = mkdtempSync(join(tmpdir(), "javamark-sbx-"));
  const manifest = join(root, "sources.json");
  const files = new Map();
  const sources = new Map();
  function add(name) {
    if (sources.has(name) || typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/.test(name)) return;
    const source = join(root, String(sources.size));
    const dir = join(source, "projects");
    mkdirSync(dir, { recursive: true });
    sources.set(name, { name, source, dir, online: false });
  }
  for (const name of selected) add(name);
  let previous;
  function save() {
    const json = JSON.stringify([...sources.values()].map(({ name, source, online }) => ({ name, source, online })));
    if (json === previous) return;
    writeFileSync(manifest + ".part", json, { mode: 0o600 });
    renameSync(manifest + ".part", manifest);
    previous = json;
  }
  save();
  const errors = new Map();
  function warn(name, message) {
    if (errors.get(name) !== message) console.warn("Sandbox", name, message);
    errors.set(name, message);
  }
  async function refresh() {
    let boxes;
    try {
      boxes = JSON.parse(String(await invoke(["ls", "--json"])));
      if (!Array.isArray(boxes)) throw new Error();
    } catch {
      for (const item of sources.values()) item.online = false;
      save();
      warn("sbx", "unavailable. Showing last known sessions.");
      return;
    }
    errors.delete("sbx");
    if (auto) {
      for (const box of boxes) {
        if (box?.agent === "claude" && box.status === "running") add(box.name);
      }
    }
    for (const item of sources.values()) {
      const { name, dir } = item;
      item.online = false;
      const box = boxes.find(b => b?.name === name && b.agent === "claude" && b.status === "running");
      if (!box) {
        warn(name, "not a running Claude sandbox. Showing last known sessions.");
        continue;
      }
      try {
        const command = ["exec", name, "sh", "-c"];
        const rows = String(await invoke([...command, list])).split("\0");
        const entries = rows.map(row => /^(\d+\.\d+) (\d+) ([^/\r\n]+\/[a-zA-Z0-9_-]+\.jsonl)$/.exec(row))
          .filter(m => m && !m[3].startsWith("../") && !m[3].startsWith("./"))
          .sort((a,b) => Number(b[1]) - Number(a[1]));
        let budget = 128 * 1024 * 1024;
        const keep = new Set();
        for (const [, stamp, bytes, relative] of entries.slice(0, 100)) {
          const size = Number(bytes);
          if (!size || size > maxBytes || size > budget) continue;
          budget -= size;
          const file = join(dir, "sbx_" + digest(JSON.stringify([name, box.id, relative])) + ".jsonl");
          keep.add(file);
          if (files.get(file) === stamp + ":" + bytes) continue;
          const data = await invoke([...command, read, "read", relative], maxBytes);
          if (data.length !== size) continue; // still growing, retry next poll
          writeFileSync(file + ".part", data, { mode: 0o600 });
          utimesSync(file + ".part", Number(stamp), Number(stamp));
          renameSync(file + ".part", file);
          files.set(file, stamp + ":" + bytes);
        }
        for (const file of files.keys()) {
          if (file.startsWith(dir + "/") && !keep.has(file)) {
            rmSync(file, { force: true });
            files.delete(file);
          }
        }
        item.online = true;
        errors.delete(name);
      } catch {
        warn(name, "read failed. Showing last known sessions.");
      }
    }
    save();
  }
  return { manifest, refresh, close: () => rmSync(root, { recursive: true, force: true }) };
}
