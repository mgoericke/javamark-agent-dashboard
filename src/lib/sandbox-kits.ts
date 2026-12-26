import { dirname } from "node:path";
import { UserError, type AgentType, type EnvFile, type EnvStart, type KitRef, type SandboxBackend } from "./agent-sandbox/backend/types.ts";
import { SBX_AGENTS, checkKitSource, checkName, checkSettingKey, envTemplate, parseKitLine, parseKitLines } from "./agent-sandbox/kits.ts";
import { presetOf } from "./sandbox-catalog.ts";
import { quote } from "./sandbox-guide.ts";

export type KitsBackend = Pick<
  SandboxBackend,
  "listKitSettings" | "setKitSetting" | "resetKitSetting" | "inspectKit" | "readEnvFile" | "writeEnvFile" | "checkEnvStart"
>;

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

/** Kits as lines, or with their arguments apart, because values in a line can't contain spaces. */
export function readKits(input: Record<string, unknown>): { kits: KitRef[]; agentKit?: KitRef } {
  const agentKit = text(input.agentKit);
  if (input.kits !== undefined && !Array.isArray(input.kits)) throw new UserError("kits must be a list");
  const kits = ((input.kits as unknown[]) ?? []).flatMap((kit) => {
    if (!kit || typeof kit !== "object") return parseKitLines([kit]);
    const { source, args } = kit as Partial<KitRef>;
    const entries = Object.entries(args ?? {});
    if (!entries.every(([k, v]) => /^[A-Za-z_][\w-]*$/.test(k) && typeof v === "string" && !/[\x00-\x1f]/.test(v))) {
      throw new UserError("Invalid kit arguments");
    }
    return [{ source: checkKitSource(text(source)), args: Object.fromEntries(entries) }];
  });
  return { kits, ...(agentKit ? { agentKit: parseKitLine(agentKit) } : {}) };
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
  const view = (file: EnvFile): EnvFileView => ({ ...file, dir: dirname(file.path) });
  return {
    settings: () => backend.listKitSettings(),
    async setSetting(key: string, value: unknown) {
      await backend.setKitSetting(checkSettingKey(key), value);
    },
    async resetSetting(key: string) {
      await backend.resetKitSetting(checkSettingKey(key));
    },
    inspect: async (line: unknown) => backend.inspectKit(parseKitLine(text(line))),

    envFile: async (dir: string) => view(await backend.readEnvFile(dir.trim())),
    /** The file for the settings of a new sandbox. Nothing is written. */
    draftEnvFile(input: Record<string, unknown>) {
      const name = checkName(text(input.name));
      const agent = SBX_AGENTS[checkAgent(input.agent)];
      const { kits, agentKit } = readKits(input);
      if (agentKit && Object.keys(agentKit.args).length) {
        throw new UserError("sbxenv.yaml has no place for arguments of the agent kit");
      }
      return { content: envTemplate(name, agentKit?.source ?? agent, kits) + presetOf(text(input.start)).extra };
    },
    async saveEnvFile(input: Record<string, unknown>) {
      if (typeof input.content !== "string" || !input.content.trim()) throw new UserError("The environment file is empty");
      const previous = typeof input.previous === "string" ? input.previous : null;
      return view(await backend.writeEnvFile(text(input.dir), input.content, previous));
    },
    async checkEnvFile(dir: unknown): Promise<EnvCheck> {
      const start = await backend.checkEnvStart(text(dir));
      return { start, ...envCommands(start) };
    },
  };
}

export type SandboxKits = ReturnType<typeof createSandboxKits>;
