import { basename, dirname } from "node:path";
import { UserError, type AgentType, type EnvFile, type EnvStart, type KitRef, type SandboxBackend } from "./agent-sandbox/backend/types.ts";
import { SBX_AGENTS, checkName, checkSettingKey, envTemplate, parseKitLine, parseKitLines } from "./agent-sandbox/kits.ts";
import { quote } from "./sandbox-guide.ts";

export type KitsBackend = Pick<
  SandboxBackend,
  "listKitSettings" | "setKitSetting" | "resetKitSetting" | "inspectKit" | "readEnvFile" | "writeEnvFile" | "checkEnvStart"
>;

/** sbxenv.yaml of a folder. If there is none yet, [content] is a proposal. */
export type EnvFileView = EnvFile & { dir: string };

export interface EnvCheck {
  start: EnvStart;
  /** Creates or joins the sandbox. sbx shows its own plan in the terminal and asks first. */
  run?: string;
  /** The same after removing the existing sandbox. */
  recreate?: string;
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function checkAgent(value: unknown): AgentType {
  const agent = text(value) as AgentType;
  if (!Object.hasOwn(SBX_AGENTS, agent)) throw new UserError("Unknown agent");
  return agent;
}

export function readKits(input: Record<string, unknown>): { kits: KitRef[]; agentKit?: KitRef } {
  const agentKit = text(input.agentKit);
  return { kits: parseKitLines(input.kits), ...(agentKit ? { agentKit: parseKitLine(agentKit) } : {}) };
}

export function envCommands(start: EnvStart): Omit<EnvCheck, "start"> {
  if (!start.exists || !start.ok || start.conflict) return {};
  const dir = dirname(start.path);
  if (/[\x00-\x1f]/.test(dir)) throw new UserError("Invalid folder name");
  const cd = `cd ${quote(dir)} && `;
  return {
    run: `${cd}sbx env run`,
    // If the user declines a step in the terminal, the ones after it don't run.
    ...(start.sandbox ? { recreate: `${cd}sbx stop ${quote(checkName(start.name))} && sbx env rm && sbx env run` } : {}),
  };
}

/** Kits and environment files. The dashboard never applies an environment file: it can run commands on this computer. */
export function createSandboxKits(backend: KitsBackend) {
  const view = (file: EnvFile, proposal: (dir: string) => string): EnvFileView => {
    const dir = dirname(file.path);
    return { ...file, dir, content: file.exists ? file.content : proposal(dir) };
  };
  return {
    settings: () => backend.listKitSettings(),
    async setSetting(key: string, value: unknown) {
      await backend.setKitSetting(checkSettingKey(key), value);
    },
    async resetSetting(key: string) {
      await backend.resetKitSetting(checkSettingKey(key));
    },
    inspect: async (line: unknown) => backend.inspectKit(parseKitLine(text(line))),

    async envFile(dir: string) {
      return view(await backend.readEnvFile(dir.trim()), (folder) => {
        const name = basename(folder).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 63).replace(/^-+|-+$/g, "");
        return envTemplate(name.length > 1 ? name : "my-sandbox", "claude");
      });
    },
    /** Proposes a file for the settings of a new sandbox. Nothing is written. */
    async draftEnvFile(input: Record<string, unknown>) {
      const name = checkName(text(input.name));
      const agent = SBX_AGENTS[checkAgent(input.agent)];
      const { kits, agentKit } = readKits(input);
      if (agentKit && Object.keys(agentKit.args).length) {
        throw new UserError("sbxenv.yaml has no place for arguments of the agent kit");
      }
      const file = await backend.readEnvFile(text(input.projectPath));
      if (file.exists) throw new UserError(`${file.path} already exists. Open it under Environment file.`, 409);
      return view(file, () => envTemplate(name, agentKit?.source ?? agent, kits));
    },
    async saveEnvFile(input: Record<string, unknown>) {
      if (typeof input.content !== "string" || !input.content.trim()) throw new UserError("The environment file is empty");
      const previous = typeof input.previous === "string" ? input.previous : null;
      return view(await backend.writeEnvFile(text(input.dir), input.content, previous), () => "");
    },
    async checkEnvFile(dir: unknown): Promise<EnvCheck> {
      const start = await backend.checkEnvStart(text(dir));
      return { start, ...envCommands(start) };
    },
  };
}

export type SandboxKits = ReturnType<typeof createSandboxKits>;
