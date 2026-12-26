import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { EnvStart, KitRef } from "../src/lib/agent-sandbox/backend/types";
import { readEnvFile, writeEnvFile } from "../src/lib/agent-sandbox/kits";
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

it("proposes a file without writing it", async () => {
  const proposal = await kits.envFile(dir);
  expect(proposal).toMatchObject({ exists: false, dir, path: file });
  expect(proposal.content).toContain(`name: "${basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}"`);
  const draft = await kits.draftEnvFile({ name: "demo", agent: "codex", projectPath: dir, kits: ["ghcr.io/o/k:1 size=big"] });
  expect(draft.content).toContain('agent: "codex"');
  expect(draft.content).toContain('source: "ghcr.io/o/k:1"');
  expect((await readEnvFile(dir)).exists).toBe(false);
});

it("saves a file only if nobody changed it in the meantime", async () => {
  await kits.saveEnvFile({ dir, content: "one", previous: null });
  await expect(kits.saveEnvFile({ dir, content: "two", previous: null })).rejects.toMatchObject({ status: 409 });
  writeFileSync(file, "agent was here");
  await expect(kits.saveEnvFile({ dir, content: "two", previous: "one" })).rejects.toMatchObject({ status: 409 });
  expect(readFileSync(file, "utf8")).toBe("agent was here");
  await expect(kits.saveEnvFile({ dir, content: " ", previous: "agent was here" })).rejects.toThrow("empty");
  expect(await kits.saveEnvFile({ dir, content: "two", previous: "agent was here" })).toMatchObject({ exists: true, content: "two" });
  await expect(kits.draftEnvFile({ name: "demo", agent: "codex", projectPath: dir })).rejects.toMatchObject({ status: 409 });
});

it("rejects unknown settings and agents, and options as a kit", async () => {
  await expect(kits.setSetting("telemetry", true)).rejects.toMatchObject({ status: 404 });
  await expect(kits.resetSetting("telemetry")).rejects.toMatchObject({ status: 404 });
  await expect(kits.inspect("--config=/x")).rejects.toThrow("Invalid kit source");
  await expect(kits.draftEnvFile({ name: "demo", agent: "sh", projectPath: dir })).rejects.toThrow("Unknown agent");
  await expect(kits.draftEnvFile({ name: "demo", agent: "codex", projectPath: dir, agentKit: "ghcr.io/o/a:1 x=1" })).rejects.toThrow("no place");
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
