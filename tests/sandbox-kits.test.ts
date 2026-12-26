import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { EnvStart, KitRef } from "../src/lib/agent-sandbox/backend/types";
import { readEnvFile, writeEnvFile } from "../src/lib/agent-sandbox/kits";
import { envExamples } from "../src/lib/agent-sandbox/examples";
import { catalogAllowed, chosenKits, presetOf } from "../src/lib/sandbox-catalog";
import { createSandboxKits, envCommands } from "../src/lib/sandbox-kits";

const dir = mkdtempSync(join(homedir(), ".dashboard-kits-test-"));
const file = join(dir, "sbxenv.yaml");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => rmSync(file, { force: true }));

const backend = {
  listKitSettings: vi.fn(async () => []),
  setKitSetting: vi.fn(async () => []),
  resetKitSetting: vi.fn(async () => []),
  inspectKit: vi.fn(async (kit: KitRef) => ({ source: kit.source, name: "k", kind: "mixin", description: "", domains: [], installs: [], args: [] })),
  readEnvFile,
  writeEnvFile,
  checkEnvStart: vi.fn(async (): Promise<EnvStart> => ({ path: file, exists: false })),
};
const kits = createSandboxKits(backend);

const ready = (extra: object = {}): EnvStart => ({
  path: "/Users/x/my project/sbxenv.yaml", exists: true, ok: true, plan: "", name: "demo", agent: "claude",
  kits: [], folders: [], ports: [], options: [], hostCommands: [], ...extra,
});

it("turns the settings of a new sandbox into a file", () => {
  const { content } = kits.draftEnvFile({
    name: "demo", agent: "codex", start: "gradle",
    kits: ["ghcr.io/o/k:1 size=big", { source: "ghcr.io/o/gate:1", args: { check: "mvn -q verify" } }],
  });
  expect(content).toContain('agent: "codex"');
  expect(content).toContain('"size": "big"');
  expect(content).toContain('"check": "mvn -q verify"');
  expect(content).toContain("  memory: 8g");
  for (const args of [{ "a b": "x" }, { a: 1 }, { a: "x\ny" }]) {
    expect(() => kits.draftEnvFile({ name: "demo", agent: "codex", kits: [{ source: "ghcr.io/o/k:1", args }] })).toThrow("arguments");
  }
});

it("starts from every example without losing a kit", () => {
  for (const { id, content } of envExamples) {
    const { chosen, others, extra } = presetOf(id);
    expect(Object.keys(chosen).length + others.length, id).toBe(content.match(/^  - (source: )?\S+\/\S+$/gm)!.length);
    expect(content.endsWith(extra), id).toBe(true);
    const draft = kits.draftEnvFile({ name: "demo", agent: "codex", start: id, kits: chosenKits(chosen, others) }).content;
    for (const [value] of content.slice(0, content.length - extra.length).matchAll(/(?<=^      \w+: ).+$/gm)) expect(draft).toContain(value.replace(/"/g, ""));
  }
  expect(presetOf("gradle")).toMatchObject({ chosen: { java: { jdk: "25", gradle: "true" } }, fileOnly: ["ports", "sandboxOptions"] });
  expect(presetOf("")).toEqual({ chosen: {}, others: [], extra: "", fileOnly: [] });
});

it("puts the offline kit last and knows if sbx accepts the source", () => {
  const list = chosenKits({ offline: {}, java: {} }, ["ghcr.io/o/k:1"]).map((k) => (typeof k === "string" ? k : k.source.split("/").pop()));
  expect(list).toEqual(["java", "ghcr.io/o/k:1", "offline"]);
  const allowed = (value: unknown) => catalogAllowed([{ key: "kit.allowedSources", value, default: [], source: "", description: "" }]);
  expect([["docker.io/"], ["github.com/"], ["*"], []].map(allowed)).toEqual([false, true, true, false]);
});

it("saves a file only if nobody changed it in the meantime", async () => {
  await kits.saveEnvFile({ dir, content: "one", previous: null });
  await expect(kits.saveEnvFile({ dir, content: "two", previous: null })).rejects.toMatchObject({ status: 409 });
  writeFileSync(file, "agent was here");
  await expect(kits.saveEnvFile({ dir, content: "two", previous: "one" })).rejects.toMatchObject({ status: 409 });
  expect(readFileSync(file, "utf8")).toBe("agent was here");
  await expect(kits.saveEnvFile({ dir, content: " ", previous: "agent was here" })).rejects.toThrow("empty");
  expect(await kits.saveEnvFile({ dir, content: "two", previous: "agent was here" })).toMatchObject({ exists: true, content: "two" });
});

it("rejects unknown settings and agents, and options as a kit", async () => {
  await expect(kits.setSetting("telemetry", true)).rejects.toMatchObject({ status: 404 });
  await expect(kits.resetSetting("telemetry")).rejects.toMatchObject({ status: 404 });
  await expect(kits.inspect("--config=/x")).rejects.toThrow("Invalid kit source");
  expect(() => kits.draftEnvFile({ name: "demo", agent: "sh" })).toThrow("Unknown agent");
  expect(() => kits.draftEnvFile({ name: "demo", agent: "codex", agentKit: "ghcr.io/o/a:1 x=1" })).toThrow("no place");
  expect(backend.setKitSetting).not.toHaveBeenCalled();
  expect(backend.inspectKit).not.toHaveBeenCalled();
});

it("only gives commands for a file that sbx accepts and a free name", () => {
  expect(envCommands(ready())).toEqual({ run: "cd '/Users/x/my project' && sbx env run" });
  expect(envCommands(ready({ sandbox: { running: true, differences: [], fileWritable: false } })).recreate).toBe(
    "cd '/Users/x/my project' && sbx stop demo && sbx env rm && sbx env run",
  );
  expect(envCommands(ready({ conflict: "/other" }))).toEqual({});
  expect(envCommands({ path: "/p", exists: true, ok: false, error: "bad" })).toEqual({});
});
