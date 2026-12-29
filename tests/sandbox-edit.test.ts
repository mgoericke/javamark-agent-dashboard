import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { Sandbox } from "../src/lib/agent-sandbox/backend/types";
import { splitKits } from "../src/lib/sandbox-catalog";
import { createSandboxEditor, testName } from "../src/lib/sandbox-edit";
import { createSandboxManager } from "../src/lib/sandbox-manager";

const project = mkdtempSync(join(homedir(), ".dashboard-edit-test-"));
const extra = mkdtempSync(join(homedir(), ".dashboard-edit-test-"));
afterAll(() => [project, extra].forEach((d) => rmSync(d, { recursive: true, force: true })));

const node = "git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/node";
let box: Record<string, unknown>;
let boxes: { name: string; id: string; status: string }[];
let calls: string[][];
let fail: (args: string[]) => string | undefined;
beforeEach(() => {
  boxes = [{ name: "shop", id: "1", status: "stopped" }];
  box = {
    id: "1", name: "shop", agent: "claude", state: "stopped", workspace: project, cpus: 2, memory: "2g",
    kits: ["docker.io/sbx/claude@sha256:ab", node],
    additional_workspaces: [{ dir: extra, target: "/data", read_only: true }],
    runtime_mounts: [{ host_path: extra, container_target: extra, read_only: false }],
  };
  calls = [];
  fail = () => undefined;
});

const run = vi.fn(async (args: string[]) => {
  const error = fail(args);
  if (error) throw new Error(error);
  const [a, b] = args;
  if (a === "ls") return JSON.stringify(boxes);
  if (a === "inspect") return JSON.stringify(box);
  if (a === "port" && b === "ls") {
    return JSON.stringify([{ sandbox_port: 3000, protocol: "tcp4" }, { sandbox_port: 8080, host_port: 18081, protocol: "tcp4" }]);
  }
  if (a === "policy") return JSON.stringify({ rules: [{ scope: "global", decision: "allow", resources: ["x"] }, { scope: "sandbox:shop", decision: "allow", resources: ["kit.example"], provenance: { created_via: "provisioned" } }, { scope: "sandbox:shop", decision: "deny", resources: ["y.example"], provenance: { created_via: "added" } }] });
  if (a === "mcp") return "[]";
  calls.push(args);
  if (a === "create") boxes.push({ name: args[2]!, id: "new-" + args[2], status: "running" });
  if (a === "rm") boxes = boxes.filter((x) => x.name !== args[2]);
  return "";
});
const secret = (name: string, scope: string) => ({ name, scope, hint: "", hosts: [], updatedAt: "" });
const editor = createSandboxEditor(
  {
    inspectKit: async (k) => ({ source: k.source, name: "node", kind: "mixin", description: "", domains: [], installs: [], args: [] }),
    listSecrets: async () => [secret("github", "global"), secret("NEXUS", "shop"), secret("mcp:x", "shop")],
    readEnvFile: async (dir) => ({ path: dir, exists: false, content: "" }),
  },
  run,
);
const input = { id: "1", confirmed: true, agent: "codex", kits: [{ source: node, args: { version: "22" } }], cpus: "4", memory: "8g", startNow: true };
const recreate = async (change = {}) => (await editor.prepareRecreate("shop", { ...input, ...change })).work(() => {});

it("reads what a sandbox has, and what it would lose", async () => {
  expect(await editor.details("shop")).toMatchObject({
    agent: "claude-code", agentKit: "", kits: [node], clone: false,
    ports: [{ port: 3000 }, { port: 8080, host: 18081 }],
    folders: [{ path: extra, target: "/data", readOnly: true, added: false }, { path: extra, readOnly: false, added: true }],
  });
  expect(await editor.own("shop")).toEqual({ secrets: ["NEXUS"], rules: ["block y.example"] });
  expect(splitKits([{ source: node, args: {} }, { source: "docker.io/a/b", args: {} }])).toEqual({ chosen: { node: {} }, others: ["docker.io/a/b"] });
  await expect(editor.details("--all")).rejects.toMatchObject({ status: 404 });
  await expect(editor.own("--all")).rejects.toMatchObject({ status: 404 });
});

it("adds and removes ports, only for this computer", async () => {
  await editor.addPort("shop", { port: "3000", host: "" });
  await editor.addPort("shop", { port: "3000", host: "4000" });
  await editor.removePort("shop", "18081:8080/tcp4");
  expect(calls).toEqual([
    ["port", "publish", "shop", "3000/tcp4"], ["port", "publish", "shop", "4000:3000/tcp4"], ["port", "unpublish", "shop", "18081:8080/tcp4"],
  ]);
  for (const bad of [{ port: "0" }, { port: "0.0.0.0:80" }, { port: "80", host: "70000" }, { port: "--help" }, {}]) {
    await expect(editor.addPort("shop", bad)).rejects.toMatchObject({ status: 400 });
  }
  await expect(editor.removePort("shop", "1/tcp4")).rejects.toMatchObject({ status: 404 });
});

it("adds folders to a running sandbox, read-only unless asked", async () => {
  box.runtime_mounts = [];
  box.additional_workspaces = null;
  await expect(editor.addFolder("shop", { path: extra })).rejects.toMatchObject({ status: 409 });
  box.state = "running";
  await editor.addFolder("shop", { path: extra });
  await editor.addFolder("shop", { path: extra, write: true });
  expect(calls).toEqual([["mount", "shop", `${extra}:${extra}:ro`], ["mount", "shop", `${extra}:${extra}:rw`]]);
  for (const path of [project, "/etc", homedir(), ""]) await expect(editor.addFolder("shop", { path })).rejects.toBeInstanceOf(Error);
});

it("removes only folders that were added later", async () => {
  await editor.removeFolder("shop", extra);
  expect(calls).toEqual([["umount", "shop", `${extra}:${extra}`]]);
  await expect(editor.removeFolder("shop", "/data")).rejects.toMatchObject({ status: 404 });
});

it("tries the settings before it replaces the sandbox, and keeps ports and folders", async () => {
  await recreate();
  const test = testName("shop");
  const create = (name: string) => [
    "create", "--name", name, "--static-mcp", "none", "--cpus", "4", "--memory", "8g", "--publish", "3000/tcp4", "--publish", "18081:8080/tcp4",
    "--kit", node, "--kit-arg", "node.version=22", "codex", project, `${extra}:/data:ro`, extra,
  ];
  expect(calls).toEqual([create(test), ["rm", "--force", test], ["rm", "--force", "shop"], create("shop")]);
});

it("leaves the sandbox alone if the settings don't work", async () => {
  fail = (args) => (args[0] === "create" ? "no such kit" : undefined);
  await expect(recreate()).rejects.toThrow("was not changed. no such kit");
  expect(calls).toEqual([]);
  expect(boxes).toHaveLength(1);
});

it("leaves the sandbox alone if it was started or replaced during the test", async () => {
  for (const change of [{ status: "running" }, { id: "2" }]) {
    boxes = [{ name: "shop", id: "1", status: "stopped" }];
    calls = [];
    fail = (args) => (args[0] === "create" && void Object.assign(boxes[0]!, change), undefined);
    await expect(recreate()).rejects.toThrow("was not changed");
    expect(calls.some((c) => c[0] === "rm" && c[2] === "shop")).toBe(false);
  }
});

it("refuses to recreate without a confirmation for this very sandbox", async () => {
  for (const bad of [{ confirmed: undefined }, { id: "2" }, { agent: "x" }, { cpus: "0" }, { cpus: "1.5" }, { memory: "100m" }, { memory: "8g --x" }]) {
    await expect(editor.prepareRecreate("shop", { ...input, ...bad })).rejects.toBeInstanceOf(Error);
  }
  box.state = "running";
  await expect(editor.prepareRecreate("shop", input)).rejects.toMatchObject({ status: 409 });
  expect(calls).toEqual([]);
});

it("hides the test sandbox and offers the command if only the last step failed", async () => {
  fail = (args) => (args[0] === "create" && args[2] === "shop" ? "disk full" : undefined);
  const listed = vi.fn(async () => boxes.map((b) => ({ ...b, status: b.status }) as unknown as Sandbox));
  const list = async () => (await listed()).map((b) => ({ ...b, id: b.name }));
  const manager = createSandboxManager({ listSandboxes: list } as never);
  let go!: () => void;
  const gate = new Promise<void>((ok) => (go = ok));
  const plan = await editor.prepareRecreate("shop", input);
  await manager.recreate("shop", { test: plan.test, work: async (r) => (await gate, plan.work(r)) });
  boxes.push({ name: plan.test, id: "t", status: "running" });
  expect((await manager.overview()).sandboxes.map((s) => s.name)).toEqual(["shop"]);
  expect(() => manager.checkIdle("shop")).toThrow("still working");
  boxes.pop();
  go();
  await vi.waitFor(async () => expect((await manager.overview()).operations[0]).toMatchObject({
    kind: "recreate", error: expect.stringContaining("disk full"), command: expect.stringContaining("sbx create --name shop "),
  }));
});

it("makes a valid name for the test sandbox", () => {
  expect(testName("shop")).toBe("shop-recreate-test");
  expect(testName("a".repeat(48) + "-" + "b".repeat(14))).toMatch(/^a{48}-recreate-test$/);
});
