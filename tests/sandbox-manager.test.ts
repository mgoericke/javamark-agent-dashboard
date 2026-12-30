import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { UserError, type CreateSandboxInput, type Sandbox } from "../src/lib/agent-sandbox/backend/types";
import { createSandboxManager, listFolders } from "../src/lib/sandbox-manager";
import { assessSbxSecurity } from "../src/lib/agent-sandbox/backend/sbx-security";
import { fromDashboard } from "../src/lib/sandbox-manager-request";

const project = mkdtempSync(join(homedir(), ".dashboard-manager-test-"));
const home = mkdtempSync(join(tmpdir(), "manager-home-"));
afterAll(() => {
  for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true });
});

const box = (name: string, status: Sandbox["status"]): Sandbox => ({
  id: name, name, agent: "claude-code", projectPath: "/p", status, createdAt: "2026-01-01T00:00:00Z",
});

function setup(boxes: Sandbox[] = []) {
  let finish!: (error?: Error) => void;
  const wait = () =>
    new Promise<never>((ok, fail) => {
      finish = (e) => (e ? fail(e) : ok(undefined as never));
    });
  const backend = {
    listSandboxes: vi.fn(async () => boxes),
    createSandbox: vi.fn((input: CreateSandboxInput) => (void input, wait())),
    startSandbox: vi.fn((id: string) => (void id, wait())),
    stopSandbox: vi.fn((id: string) => (void id, wait())),
    removeSandbox: vi.fn((id: string) => (void id, wait())),
  };
  return { backend, manager: createSandboxManager(backend), finish: (e?: Error) => finish(e) };
}
const input = { name: "demo-box", agent: "codex", projectPath: project, startNow: true };

it("creates in the background and shows the progress", async () => {
  const { backend, manager, finish } = setup();
  await manager.create(input);
  expect(backend.createSandbox).toHaveBeenCalledWith({ ...input, secrets: [], kits: [] });
  expect((await manager.overview()).operations).toEqual([{ name: "demo-box", kind: "create" }]);
  await expect(manager.create(input)).rejects.toMatchObject({ status: 409 });
  finish();
  await vi.waitFor(async () => expect((await manager.overview()).operations).toEqual([]));
});

it("keeps a failure until it is dismissed", async () => {
  const { manager, finish } = setup([box("a1", "stopped")]);
  await manager.start("a1");
  manager.dismiss("a1");
  expect((await manager.overview()).operations).toHaveLength(1);
  finish(new Error("no space"));
  await vi.waitFor(async () =>
    expect((await manager.overview()).operations).toEqual([{ name: "a1", kind: "start", error: "no space" }]));
  manager.dismiss("a1");
  expect((await manager.overview()).operations).toEqual([]);
});

it("rejects bad input before sbx is called", async () => {
  const { backend, manager } = setup([box("taken", "running")]);
  for (const bad of [
    { ...input, name: "--force" },
    { ...input, name: "Upper" },
    { ...input, agent: "toString" },
    { ...input, projectPath: homedir() },
    { ...input, projectPath: "/etc" },
    { ...input, projectPath: "" },
    { ...input, name: "taken" },
  ]) await expect(manager.create(bad)).rejects.toBeInstanceOf(UserError);
  expect(backend.createSandbox).not.toHaveBeenCalled();
  expect((await manager.overview()).operations).toEqual([]);
});

it("removes only stopped sandboxes and acts only on known ones", async () => {
  const { backend, manager } = setup([box("up", "running"), box("down", "stopped")]);
  await expect(manager.remove("up")).rejects.toMatchObject({ status: 409 });
  for (const act of [manager.start, manager.stop, manager.remove]) {
    await expect(act("--all")).rejects.toMatchObject({ status: 404 });
  }
  expect(backend.removeSandbox).not.toHaveBeenCalled();
  await manager.remove("down");
  expect(backend.removeSandbox).toHaveBeenCalledWith("down");
});

it("reports why sbx is unavailable", async () => {
  const { backend, manager } = setup();
  backend.listSandboxes.mockRejectedValue(new UserError("sbx is not installed", 503));
  expect(await manager.overview()).toMatchObject({ available: false, note: "sbx is not installed", sandboxes: [] });
});

it("lists only visible folders inside home", async () => {
  mkdirSync(join(home, "code", "app"), { recursive: true });
  mkdirSync(join(home, ".ssh"));
  writeFileSync(join(home, "file.txt"), "");
  expect(await listFolders("", home)).toEqual({ path: "~", parent: null, folders: ["code"] });
  expect(await listFolders("~/code", home)).toEqual({ path: "~/code", parent: "~", folders: ["app"] });
  await expect(listFolders("~/../..", home)).rejects.toMatchObject({ status: 403 });
  await expect(listFolders(home + "-other", home)).rejects.toMatchObject({ status: 403 });
});

it("accepts only same-origin requests from the dashboard page", () => {
  const ok = { host: "127.0.0.1:3737", "sec-fetch-site": "same-origin", "x-agent-dashboard": "sandboxes", origin: "http://127.0.0.1:3737" };
  expect(fromDashboard("POST", ok, 3737)).toBe(true);
  expect(fromDashboard("GET", { ...ok, origin: undefined }, 3737)).toBe(true);
  for (const bad of [
    { host: "evil.example:3737" },
    { host: "127.0.0.1:9999" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": undefined },
    { "x-agent-dashboard": undefined },
    { origin: undefined },
    { origin: "http://localhost:3737" },
  ]) expect(fromDashboard("POST", { ...ok, ...bad }, 3737)).toBe(false);
});

it("exposes security advisory status independently of listing sandboxes", async () => {
  const { backend } = setup();
  const securityStatus = vi.fn(async () => assessSbxSecurity("v0.54.0", "linux"));
  const manager = createSandboxManager({ ...backend, securityStatus });
  expect(await manager.overview()).toMatchObject({ available: true, security: { status: "affected", version: "0.54.0" } });
  backend.listSandboxes.mockRejectedValue(new UserError("daemon unavailable", 503));
  expect(await manager.overview()).toMatchObject({ available: false, security: { status: "affected" } });
});
