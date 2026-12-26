import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { findSbx } from "./agent-sandbox/backend/sbx-bin.ts";
import {
  UserError,
  type AllowedDomain,
  type NetworkEvent,
  type SandboxBackend,
  type SecretInfo,
} from "./agent-sandbox/backend/types.ts";

export type AccessBackend = Pick<
  SandboxBackend,
  "listSecrets" | "setSecret" | "removeSecret" | "listDomains" | "addDomain" | "removeDomain" | "networkLog"
>;

/** Never holds the value, only the hint sbx reports. */
export interface SecretRow extends SecretInfo {
  /** Set by sbx itself, e.g. for the IntelliJ access. Deleting it here would break that. */
  internal: boolean;
}

export interface DomainRow extends AllowedDomain {
  /** Other domains in the same sbx rule. sbx can only remove the whole rule. */
  together: string[];
}

export interface SbxRule {
  resource_type: string;
  decision: string;
  scope: string;
  editable?: boolean;
  resources?: string[];
  provenance?: { created_via?: string };
}

const run = promisify(execFile);
async function readRules(): Promise<SbxRule[]> {
  const { stdout } = await run(findSbx(), ["policy", "ls", "--json", "--no-input"], {
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(stdout).rules ?? [];
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isInternal = (name: string) => name.startsWith("mcp:");

export function createSandboxAccess(backend: AccessBackend, rules: () => Promise<SbxRule[]> = readRules) {
  /** Picks the same rule as removeDomain in the copied backend. */
  function together(list: SbxRule[], domain: string) {
    const rule = list.find(
      (r) =>
        r.resource_type === "network" && r.decision === "allow" && r.scope === "global" && r.editable &&
        r.provenance?.created_via !== "default" && r.resources?.includes(domain),
    );
    return (rule?.resources ?? []).filter((d) => d !== domain);
  }

  return {
    async secrets(): Promise<SecretRow[]> {
      return (await backend.listSecrets()).map((s) => ({ ...s, internal: isInternal(s.name) }));
    },

    async setSecret(input: Record<string, unknown>) {
      const name = text(input.name);
      if (isInternal(name)) throw new UserError("sbx manages this secret itself");
      // The value is passed on as it is: spaces can be part of it.
      const value = typeof input.value === "string" ? input.value : "";
      const hosts = text(input.hosts).split(/[\s,]+/).filter(Boolean);
      await backend.setSecret(name, value, hosts, text(input.scope) || "global");
    },

    async removeSecret(name: string, scope: string) {
      if (isInternal(name)) throw new UserError("sbx manages this secret itself");
      await backend.removeSecret(name, scope || "global");
    },

    async domains(): Promise<DomainRow[]> {
      const [domains, list] = await Promise.all([backend.listDomains(), rules()]);
      return domains.map((d) => ({ ...d, together: d.builtin ? [] : together(list, d.domain) }));
    },

    async addDomain(input: Record<string, unknown>) {
      await backend.addDomain(text(input.domain), text(input.note).slice(0, 200) || undefined);
    },

    /** `confirmed`: the other domains the user was told will go too. */
    async removeDomain(domain: string, confirmed: string[]) {
      const others = together(await rules(), domain);
      if (others.some((d) => !confirmed.includes(d))) {
        throw new UserError(`This also removes ${others.join(", ")}. Reload the list and confirm again.`, 409);
      }
      await backend.removeDomain(domain);
    },

    networkLog: (): Promise<NetworkEvent[]> => backend.networkLog({ limit: 1000, onlyBlocked: false }),
  };
}

export type SandboxAccess = ReturnType<typeof createSandboxAccess>;
