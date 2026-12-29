import { execFile } from "node:child_process";
import { checkProjectPath } from "./agent-sandbox/backend/sbx.ts";
import { findSbx, sbxMissingHint } from "./agent-sandbox/backend/sbx-bin.ts";
import { UserError, type AgentType, type SandboxBackend } from "./agent-sandbox/backend/types.ts";
import { SBX_AGENTS, kitArgFlags } from "./agent-sandbox/kits.ts";
import { quote } from "./sandbox-guide.ts";
import { checkAgent, readKits } from "./sandbox-kits.ts";

export interface SandboxPort {
  port: number;
  /** Missing if sbx picks one at every start. */
  host?: number;
  protocol: string;
}

export interface SandboxFolder {
  path: string;
  target: string;
  readOnly: boolean;
  /** Added after the sandbox was created. Only these can be removed again. */
  added: boolean;
}

/** What sbx tells about a sandbox. It reports no kit arguments and no environment variables. */
export interface SandboxDetails {
  id: string;
  name: string;
  running: boolean;
  stopped: boolean;
  projectPath: string;
  /** The agent works on a copy of the repository inside the sandbox. */
  clone: boolean;
  agent: AgentType;
  /** Set if the agent is not one of the three built-in ones. */
  agentKit: string;
  kits: string[];
  cpus?: number;
  memory?: string;
  ports: SandboxPort[];
  folders: SandboxFolder[];
  mcp: string[];
  envFile: boolean;
}

/** What applies only to this sandbox. sbx deletes it with the sandbox. */
export interface SandboxOwn {
  secrets: string[];
  rules: string[];
}

interface Mount {
  host_path: string;
  container_target: string;
  read_only?: boolean;
}
interface Inspect {
  id: string;
  name: string;
  agent?: string;
  state?: string;
  kits?: string[] | null;
  cpus?: number;
  memory?: string;
  workspace?: string;
  source_repo_dir?: string;
  additional_workspaces?: { dir: string; target?: string; read_only?: boolean }[] | null;
  runtime_mounts?: Mount[] | null;
  mcp_servers?: (string | { name?: string })[] | null;
}

export type EditBackend = Pick<SandboxBackend, "inspectKit" | "listSecrets" | "readEnvFile">;
export type RunSbx = (args: string[], timeoutMs?: number) => Promise<string>;

/** Never through a shell. */
const runSbx: RunSbx = (args, timeoutMs = 60_000) =>
  new Promise((ok, fail) => {
    const bin = findSbx();
    const child = execFile(
      bin,
      [...args, "--no-input"],
      { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, NO_COLOR: "1" } },
      (error, stdout, stderr) => {
        if (!error) return ok(stdout);
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return fail(new UserError(sbxMissingHint(bin), 503));
        const lines = (stderr || stdout || error.message).split("\n").map((l) => l.trim()).filter(Boolean);
        const line = lines.find((l) => l.startsWith("error:")) ?? lines.at(-1) ?? "sbx call failed";
        fail(new UserError(line.replace(/^error:\s*/, ""), 502));
      },
    );
    child.stdin?.end();
  });

/** Ending of the name of the sandbox that tries out new settings. bin/sandboxes.mjs ignores it. */
export const TEST_SUFFIX = "-recreate-test";
export const testName = (name: string) => name.slice(0, 63 - TEST_SUFFIX.length).replace(/[-.]+$/, "") + TEST_SUFFIX;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const unique = (list: string[]) => [...new Set(list)];

function portNumber(value: unknown, label: string) {
  const n = typeof value === "number" ? value : /^\d+$/.test(text(value)) ? Number(text(value)) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new UserError(`${label} must be a number from 1 to 65535`);
  return n;
}
/** sbx binds ports without an address only to this computer. */
const portSpec = (p: SandboxPort) => `${p.host ? `${p.host}:` : ""}${p.port}/${p.protocol}`;
const folderSpec = (f: SandboxFolder) => `${f.path}${f.target === f.path ? "" : `:${f.target}`}${f.readOnly ? ":ro" : ""}`;

function limits(input: Record<string, unknown>) {
  const cpus = text(input.cpus);
  const memory = text(input.memory).toLowerCase();
  if (cpus && !/^[1-9]\d{0,2}$/.test(cpus)) throw new UserError("CPUs must be a whole number, or empty for automatic");
  const size = /^([1-9]\d*)([mg])$/.exec(memory);
  if (memory && (!size || Number(size[1]) * (size[2] === "g" ? 1024 : 1) < 512)) {
    throw new UserError("Memory must be at least 512m, for example 8g, or empty for automatic");
  }
  return [...(cpus ? ["--cpus", cpus] : []), ...(memory ? ["--memory", memory] : [])];
}

export interface Recreation {
  /** The name of the sandbox that tries the settings first. */
  test: string;
  work: (replacing: () => void) => Promise<void>;
}

/** Thrown after the old sandbox is gone. */
export class RecreateError extends Error {
  command: string;
  constructor(message: string, command: string) {
    super(message);
    this.command = command;
  }
}

/** Changes sandboxes that already exist. */
export function createSandboxEditor(backend: EditBackend, run: RunSbx = runSbx) {
  const json = async <T,>(args: string[]) => JSON.parse(await run([...args, "--json"])) as T;
  const names = async () => (await json<{ name: string; id: string; status: string }[]>(["ls"]));

  async function details(name: string): Promise<SandboxDetails> {
    // Also keeps anything that looks like an option away from the other calls.
    if (!(await names()).some((s) => s.name === name)) throw new UserError(`Sandbox ${name} not found`, 404);
    const [box, ports] = await Promise.all([
      json<Inspect>(["inspect", name]),
      json<{ host_port?: number; sandbox_port: number; protocol: string }[]>(["port", "ls", name]),
    ]);
    const [workload = "", ...kits] = box.kits ?? [];
    const agent = (Object.keys(SBX_AGENTS) as AgentType[]).find((a) => SBX_AGENTS[a] === box.agent);
    const builtin = agent && (!workload || workload.startsWith(`docker.io/sbx/${box.agent}`));
    const projectPath = box.source_repo_dir ?? box.workspace ?? "";
    const envFile = projectPath ? await backend.readEnvFile(projectPath).then((f) => f.exists, () => false) : false;
    return {
      id: box.id,
      name,
      running: box.state === "running",
      stopped: box.state === "stopped",
      projectPath,
      clone: !!box.source_repo_dir,
      agent: agent ?? "claude-code",
      agentKit: builtin ? "" : workload,
      kits,
      cpus: box.cpus,
      memory: box.memory,
      ports: ports
        .map((p) => ({ port: p.sandbox_port, host: p.host_port, protocol: p.protocol }))
        .sort((a, b) => a.port - b.port || (a.host ?? 0) - (b.host ?? 0)),
      folders: [
        ...(box.additional_workspaces ?? []).map((w) => ({
          path: w.dir, target: w.target ?? w.dir, readOnly: !!w.read_only, added: false,
        })),
        ...(box.runtime_mounts ?? []).map((m) => ({
          path: m.host_path, target: m.container_target, readOnly: !!m.read_only, added: true,
        })),
      ],
      mcp: (box.mcp_servers ?? []).map((s) => (typeof s === "string" ? s : (s.name ?? ""))).filter(Boolean),
      envFile,
    };
  }

  /** Apart from the details, because sbx can take half a minute to list secrets. */
  async function own(name: string): Promise<SandboxOwn> {
    if (!(await names()).some((s) => s.name === name)) throw new UserError(`Sandbox ${name} not found`, 404);
    const [secrets, policy] = await Promise.all([
      backend.listSecrets(),
      json<{ rules?: { scope: string; decision: string; resources?: string[]; provenance?: { created_via?: string } }[] }>(["policy", "ls", name]),
    ]);
    return {
      secrets: unique(secrets.filter((s) => s.scope === name && !s.name.startsWith("mcp:")).map((s) => s.name)),
      rules: unique(
        (policy.rules ?? [])
          // Rules of kits come back with the kits.
          .filter((r) => r.scope !== "global" && r.provenance?.created_via !== "provisioned")
          .flatMap((r) => (r.resources ?? []).map((host) => `${r.decision === "deny" ? "block" : "allow"} ${host}`)),
      ),
    };
  }

  return {
    details,
    own,

    async addPort(name: string, input: Record<string, unknown>) {
      await details(name);
      const port = portNumber(input.port, "The port in the sandbox");
      const host = text(input.host) ? portNumber(input.host, "The port on this computer") : undefined;
      // Starts a stopped sandbox.
      await run(["port", "publish", name, portSpec({ port, host, protocol: "tcp4" })], 3 * 60_000);
    },
    async removePort(name: string, spec: string) {
      const port = (await details(name)).ports.find((p) => portSpec(p) === spec);
      if (!port) throw new UserError("This port is not published anymore", 404);
      await run(["port", "unpublish", name, portSpec(port)]);
    },

    async addFolder(name: string, input: Record<string, unknown>) {
      const box = await details(name);
      if (!box.running) throw new UserError(`Start "${name}" before you add a folder`, 409);
      const path = await checkProjectPath(text(input.path));
      if (path.includes(":")) throw new UserError("sbx can't add folders with a colon in their name");
      if (path === box.projectPath || box.folders.some((f) => f.path === path)) {
        throw new UserError("The sandbox already has this folder", 409);
      }
      await run(["mount", name, `${path}:${path}:${input.write === true ? "rw" : "ro"}`]);
    },
    async removeFolder(name: string, target: string) {
      const folder = (await details(name)).folders.find((f) => f.added && f.target === target);
      if (!folder) throw new UserError("Only folders added later can be removed", 404);
      await run(["umount", name, `${folder.path}:${folder.target}`]);
    },

    /** Checks everything that can be checked without a new sandbox. */
    async prepareRecreate(name: string, input: Record<string, unknown>): Promise<Recreation> {
      const box = await details(name);
      if (input.confirmed !== true || input.id !== box.id) {
        throw new UserError("This sandbox has changed. Open it again and confirm once more.", 409);
      }
      if (!box.stopped) throw new UserError(`Stop "${name}" before you recreate it`, 409);
      if (!box.projectPath) throw new UserError("This sandbox has no project folder, so it can't be recreated here");
      const project = await checkProjectPath(box.projectPath);
      const { kits, agentKit } = readKits(input);
      const agent = agentKit?.source ?? SBX_AGENTS[checkAgent(input.agent)];
      const size = limits(input);
      const kitFlags = [
        ...kits.flatMap((k) => ["--kit", k.source]),
        ...(await kitArgFlags(agentKit ? [agentKit, ...kits] : kits, (k) => backend.inspectKit(k))),
      ];
      const mcp = (await json<{ name: string }[]>(["mcp", "ls"])).some((s) => s.name === "idea-safe") ? "idea-safe" : "none";
      const create = (as: string) => [
        "create", "--name", as, "--static-mcp", mcp, ...(box.clone ? ["--clone"] : []), ...size,
        ...box.ports.flatMap((p) => ["--publish", portSpec(p)]), ...kitFlags, agent, project, ...box.folders.map(folderSpec),
      ];
      const test = testName(name);
      if ((await names()).some((s) => s.name === test)) {
        throw new UserError(`Remove the sandbox "${test}" first. It is left over from an earlier try.`, 409);
      }
      const minutes = 60_000;
      return {
        test,
        async work(replacing) {
          // sbx can't rename a sandbox. So the settings are tried under another name before the old one goes.
          let failure: unknown;
          try {
            await run(create(test), 10 * minutes);
          } catch (e) {
            failure = e;
          }
          if (!failure || (await names()).some((s) => s.name === test)) await run(["rm", "--force", test], 2 * minutes);
          if (failure) {
            const reason = failure instanceof Error ? failure.message : "sbx call failed";
            throw new UserError(`The new settings don't work, so the sandbox was not changed. ${reason}`, 502);
          }
          const now = (await names()).find((s) => s.name === name);
          if (now?.id !== box.id || now.status !== "stopped") {
            throw new UserError("The sandbox was started or replaced in the meantime, so it was not changed.", 409);
          }
          replacing();
          await run(["rm", "--force", name], 2 * minutes);
          try {
            await run(create(name), 10 * minutes);
          } catch (e) {
            const reason = e instanceof Error ? e.message : "sbx call failed";
            throw new RecreateError(
              `The old sandbox is removed, but sbx could not create the new one. ${reason}`,
              ["sbx", ...create(name)].map(quote).join(" "),
            );
          }
          if (input.startNow !== true) await run(["stop", name], 2 * minutes);
        },
      };
    },
  };
}

export type SandboxEditor = ReturnType<typeof createSandboxEditor>;
