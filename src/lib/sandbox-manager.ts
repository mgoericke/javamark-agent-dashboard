import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import { checkProjectPath, createSbxBackend, type SbxBackend } from "./agent-sandbox/backend/sbx.ts";
import { UserError, type Sandbox, type SandboxBackend } from "./agent-sandbox/backend/types.ts";
import type { SbxSecurityStatus } from "./agent-sandbox/backend/sbx-security.ts";
import { checkName } from "./agent-sandbox/kits.ts";
import { RecreateError, createSandboxEditor, type Recreation, type SandboxEditor } from "./sandbox-edit.ts";
import { createSandboxAccess, type SandboxAccess } from "./sandbox-access.ts";
import { checkAgent, createSandboxKits, readKits, type SandboxKits } from "./sandbox-kits.ts";

/** Something sbx is doing (or failed to do) to one sandbox. */
export interface SandboxOperation {
  name: string;
  kind: "create" | "start" | "stop" | "remove" | "recreate";
  /** While new settings are tried out: the name of the sandbox for that. */
  test?: string;
  /** Set when it failed. Stays until dismissed or until the next action on this sandbox. */
  error?: string;
  /** Creates the sandbox in the terminal, if only the last step failed. */
  command?: string;
}

export interface SandboxOverview {
  available: boolean;
  /** Why sbx can't be used. */
  note?: string;
  security?: SbxSecurityStatus;
  sandboxes: Sandbox[];
  operations: SandboxOperation[];
}

export type ManagedBackend = Pick<
  SandboxBackend,
  "listSandboxes" | "createSandbox" | "startSandbox" | "stopSandbox" | "removeSandbox"
> & Partial<Pick<SbxBackend, "securityStatus">>;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Creating a sandbox may download an image for minutes, longer than some browsers
 * wait for a response. So actions run in the background and the page polls overview().
 */
export function createSandboxManager(backend: ManagedBackend) {
  const operations = new Map<string, SandboxOperation>();

  /** Reserves the sandbox, checks the action, then runs it in the background. */
  async function begin(
    name: string,
    kind: SandboxOperation["kind"],
    check: (sandbox: Sandbox | undefined) => void,
    work: (op: SandboxOperation) => Promise<unknown>,
  ) {
    const previous = operations.get(name);
    if (previous && !previous.error) throw new UserError(`sbx is still working on "${name}"`, 409);
    const op: SandboxOperation = { name, kind };
    operations.set(name, op);
    try {
      check((await backend.listSandboxes()).find((s) => s.id === name));
    } catch (e) {
      if (previous) operations.set(name, previous);
      else operations.delete(name);
      throw e;
    }
    void work(op).then(
      () => operations.delete(name),
      (e: unknown) => {
        op.error = e instanceof Error ? e.message : "sbx call failed";
        delete op.test;
        if (e instanceof RecreateError) op.command = e.command;
      },
    );
  }

  function existing(name: string) {
    return (sandbox: Sandbox | undefined) => {
      if (!sandbox) throw new UserError(`Sandbox ${name} not found`, 404);
    };
  }

  function checkStopped(name: string, action: string) {
    return (sandbox: Sandbox | undefined) => {
      existing(name)(sandbox);
      if (sandbox!.status !== "stopped" && sandbox!.status !== "error") {
        throw new UserError(`Stop "${name}" before you ${action} it`, 409);
      }
    };
  }

  return {
    async overview(): Promise<SandboxOverview> {
      const ops = () => [...operations.values()];
      const security = backend.securityStatus?.();
      try {
        const tests = ops().map((o) => o.test);
        const sandboxes = (await backend.listSandboxes()).filter((s) => !tests.includes(s.name));
        return { available: true, sandboxes, operations: ops(), security: await security };
      } catch (e) {
        if (!(e instanceof UserError)) throw e;
        return { available: false, note: e.message, sandboxes: [], operations: ops(), security: await security };
      }
    },

    async create(input: Record<string, unknown>) {
      const name = checkName(text(input.name));
      const agent = checkAgent(input.agent);
      const kits = readKits(input);
      const projectPath = await checkProjectPath(text(input.projectPath));
      await begin(
        name,
        "create",
        (sandbox) => {
          if (sandbox) throw new UserError(`A sandbox named "${name}" already exists`, 409);
        },
        () => backend.createSandbox({ name, agent, projectPath, secrets: [], ...kits, startNow: input.startNow === true }),
      );
    },

    start: (name: string) => begin(name, "start", existing(name), () => backend.startSandbox(name)),
    stop: (name: string) => begin(name, "stop", existing(name), () => backend.stopSandbox(name)),
    /** sbx removes with --force, so a running sandbox has to be stopped first. */
    remove: (name: string) =>
      begin(
        name,
        "remove",
        checkStopped(name, "remove"),
        () => backend.removeSandbox(name),
      ),
    recreate: (name: string, { test, work }: Recreation) =>
      begin(name, "recreate", checkStopped(name, "recreate"), (op) => {
        op.test = test;
        return work(() => delete op.test);
      }),
    /** Refuses a change while sbx works on the sandbox. */
    checkIdle(name: string) {
      const op = operations.get(name);
      if (op && !op.error) throw new UserError(`sbx is still working on "${name}"`, 409);
    },

    dismiss(name: string) {
      if (operations.get(name)?.error) operations.delete(name);
    },
  };
}

export type SandboxManager = ReturnType<typeof createSandboxManager>;

// One instance per process: route modules can be loaded more than once.
const shared = globalThis as typeof globalThis & { __sandboxes?: { manager: SandboxManager; editor: SandboxEditor; access: SandboxAccess; kits: SandboxKits } };
export function sandboxServices() {
  if (!shared.__sandboxes) {
    const backend = createSbxBackend();
    shared.__sandboxes = { manager: createSandboxManager(backend), editor: createSandboxEditor(backend), access: createSandboxAccess(backend), kits: createSandboxKits(backend) };
  }
  return shared.__sandboxes;
}

export interface FolderList {
  path: string;
  parent: string | null;
  folders: string[];
}

/** Folders inside the home directory, for the project picker. Follows listFolders in the Agent Sandbox web UI. */
export async function listFolders(path: string, home = homedir()): Promise<FolderList> {
  const target = resolve(/*turbopackIgnore: true*/ path ? path.replace(/^~(?=$|[\\/])/, () => home) : home);
  if (target !== home && !target.startsWith(home + sep)) {
    throw new UserError("Only folders inside your home directory", 403);
  }
  const entries = await readdir(/*turbopackIgnore: true*/ target, { withFileTypes: true }).catch(() => {
    throw new UserError("Folder not readable", 404);
  });
  const display = (p: string) => "~" + p.slice(home.length).split(sep).join("/");
  return {
    path: display(target),
    parent: target === home ? null : display(resolve(/*turbopackIgnore: true*/ target, "..")),
    folders: entries
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b)),
  };
}
