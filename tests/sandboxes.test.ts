import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { sandboxMirror } from "../bin/sandboxes.mjs";
import { getSession, listSessions, transcriptFingerprints } from "@/lib/claude/store";

it("keeps identical Claude IDs distinct, follows changes and skips stopped sandboxes", async () => {
  const host = mkdtempSync(join(tmpdir(), "jm-host-"));
  const prompt = (uuid: string) => JSON.stringify({
    type: "user", uuid, sessionId: "same", timestamp: "2026-01-01T10:00:00Z",
    message: { role: "user", content: uuid },
  }) + "\n";
  mkdirSync(join(host, "project"));
  writeFileSync(join(host, "project", "same.jsonl"), prompt("host"));
  let data = prompt("guest");
  const calls: string[] = [];
  const mirror = sandboxMirror(["one", "two", "offline"], async (args: string[]) => {
    if (args[0] === "ls") return Buffer.from(JSON.stringify(["one", "two", "offline"].map(name => ({
      name, agent: "claude", id: name, status: name === "offline" ? "stopped" : "running",
    }))));
    calls.push(args[1]);
    return Buffer.from(args.length === 5 ? "1700000000.0 " + data.length + " project/same.jsonl\0" : data);
  });
  vi.stubEnv("CLAUDE_PROJECTS_DIR", host);
  vi.stubEnv("AGENT_DASHBOARD_SBX_MANIFEST", mirror.manifest);
  try {
    await mirror.refresh();
    const sessions = await listSessions();
    expect(sessions.map(s => s.sandbox ?? "host").sort()).toEqual(["host", "one", "two"]);
    expect(new Set(sessions.map(s => s.id)).size).toBe(3);
    const id = sessions.find(s => s.sandbox === "one")!.id;
    const before = await transcriptFingerprints();
    data += prompt("again");
    await mirror.refresh();
    expect((await transcriptFingerprints()).get(id)).not.toBe(before.get(id));
    const session = await getSession(id);
    expect(session?.events.filter(e => e.kind === "user_prompt")).toHaveLength(2);
    expect(session?.events.every(e => e.sessionId === id)).toBe(true);
    expect(calls).not.toContain("offline");
  } finally {
    mirror.close();
    vi.unstubAllEnvs();
    rmSync(host, { recursive: true, force: true });
  }
  expect(existsSync(mirror.manifest)).toBe(false);
});

it("rejects CLI flags and unsafe paths from sandbox output", async () => {
  expect(() => sandboxMirror(["--help"])).toThrow("Invalid --sandbox name");
  const calls: string[][] = [];
  const mirror = sandboxMirror(["demo"], async (args: string[]) => {
    calls.push(args);
    if (args[0] === "ls") return Buffer.from('[{"name":"demo","agent":"claude","status":"running"}]');
    return Buffer.from("12.0 5 ../bad.jsonl\0" + "12.0 5 project/../../etc/passwd\0" + "12.0 5 project/tool.sh\0");
  });
  try {
    await mirror.refresh();
    expect(calls).toHaveLength(2);
  } finally {
    mirror.close();
  }
});

it("discovers new Claude sandboxes, filters by environment and project, and retains offline snapshots", async () => {
  const { sessionsFor } = await import("@/lib/claude/project-filter");
  const host = mkdtempSync(join(tmpdir(), "jm-host-"));
  const text = JSON.stringify({ type: "user", sessionId: "demo", uuid:"a", cwd:"/work/cart",
    timestamp:"2026-01-01T10:00:00Z", message:{role:"user",content:"hello"} }) + "\n";
  const boxes = [{name:"other",agent:"opencode",status:"running"}, {name:"dev",agent:"claude",status:"stopped"}];
  const mirror = sandboxMirror([], async (args: string[]) => {
    if (args[0] === "ls") return Buffer.from(JSON.stringify(boxes));
    expect(args[1]).toBe("dev");
    expect(boxes[1].status).toBe("running");
    return Buffer.from(args.length === 5 ? "1700000000.0 " + text.length + " project/demo.jsonl\0" : text);
  }, true);
  vi.stubEnv("CLAUDE_PROJECTS_DIR", host);
  vi.stubEnv("AGENT_DASHBOARD_SBX_MANIFEST", mirror.manifest);
  try {
    await mirror.refresh();
    expect((await sessionsFor(null)).environments).toHaveLength(2);
    boxes[1].status = "running";
    await mirror.refresh();
    expect((await sessionsFor(null, "host")).sessions).toHaveLength(0);
    expect((await sessionsFor("cart", "sbx:dev")).sessions).toHaveLength(1);
    expect((await sessionsFor("other", "sbx:dev")).sessions).toHaveLength(0);
    boxes[1].status = "stopped";
    await mirror.refresh();
    expect((await sessionsFor(null)).environments[2]).toMatchObject({label:"dev (offline)",count:1});
  } finally {
    mirror.close();
    vi.unstubAllEnvs();
    rmSync(host, {recursive:true, force:true});
  }
});
