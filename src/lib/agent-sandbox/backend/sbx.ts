// Copied from javamark-agent-sandbox (web-ui/src/backend/sbx.ts, commit 0df5db5a7bef), Copyright 2026 Mark Göricke.
// Licensed under the Apache License 2.0, see LICENSE and NOTICE.md in src/lib/agent-sandbox.
// Only this header was added.

import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { PROBE_NAME, envStart, type SbxInspect } from "../envstart.ts";
import { KIT_SETTING_KEYS, SBX_AGENTS, checkName, checkSettingKey, encodeSetting, kitArgFlags, readEnvFile, writeEnvFile } from "../kits.ts";
import {
  UserError,
  type AgentType,
  type AllowedDomain,
  type BackendInfo,
  type CreateSandboxInput,
  type EnvFile,
  type EnvPlan,
  type EnvStart,
  type KitInfo,
  type KitRef,
  type KitSetting,
  type KitSettingKey,
  type McpSettings,
  type McpToolGroup,
  type NetworkEvent,
  type Sandbox,
  type SandboxBackend,
  type SandboxStatus,
  type SecretInfo,
} from "./types.ts";
import { findSbx, sbxMissingHint } from "./sbx-bin.ts";
import { assessSbxSecurity, type SbxSecurityStatus } from "./sbx-security.ts";

/**
 * Docker Sandboxes (sbx) behind the SandboxBackend interface.
 *
 * Talks to sbx only through its CLI (`--json`, `--no-input`) via execFile, never
 * through a shell and never through the undocumented daemon socket. Secret values
 * go in over stdin, so they never show up in the process list or in logs.
 * Sandboxes are addressed by name; the UI's `id` is the sbx sandbox name.
 */

const AGENT_BY_SBX: Record<string, AgentType> = { claude: "claude-code", codex: "codex", opencode: "opencode" };

/** Services sbx knows natively (`sbx secret set <service>`); all others become custom secrets. */
const BUILTIN_SERVICES: Record<string, string[]> = {
  anthropic: ["api.anthropic.com", "console.anthropic.com", "claude.ai"],
  openai: ["api.openai.com", "chatgpt.com"],
  github: ["api.github.com", "github.com", "raw.githubusercontent.com"],
  google: ["generativelanguage.googleapis.com", "aiplatform.googleapis.com"],
  groq: ["api.groq.com"],
  mistral: ["api.mistral.ai"],
  xai: ["api.x.ai"],
  cursor: ["cursor.com"],
  droid: ["api.factory.ai"],
  nebius: ["api.studio.nebius.com"],
};

/**
 * Filtered IntelliJ MCP, registered by the IntelliJ plugin ("IDE-Zugriff in sbx registrieren").
 * The plugin owns its token, so the UI never registers it itself.
 */
const MCP_NAME = "idea-safe";
/** Older unfiltered entry pointing straight at the IDE. Never attach it to a sandbox. */
const UNFILTERED_MCP_NAME = "idea";
const DEFAULT_IDE_ENDPOINT = "http://127.0.0.1:64480/mcp";

/** Labels for the default rule sets sbx ships with its "balanced" preset. */
const RULE_LABELS: Record<string, string> = {
  "default-ai-services": "sbx default: AI services",
  "default-package-managers": "sbx default: package managers",
  "default-code-and-containers": "sbx default: code & containers",
  "default-cloud-infrastructure": "sbx default: cloud",
  "default-os-packages": "sbx default: OS packages",
  "default-cert-validation": "sbx default: certificate validation",
};

interface RunOptions {
  stdin?: string;
  timeoutMs?: number;
  cwd?: string;
}

export class SbxBackend implements SandboxBackend {
  private readonly bin: string;
  /** Notes typed in the UI for domains; sbx itself has no field for them. Kept only for this run. */
  private readonly domainNotes = new Map<string, string>();

  constructor(bin = findSbx()) {
    this.bin = bin;
  }

  // ---------------------------------------------------------------- CLI

  private run(args: string[], opts: RunOptions = {}): Promise<string> {
    return new Promise((resolvePromise, reject) => {
      const child = execFile(
        this.bin,
        [...args, "--no-input"],
        { timeout: opts.timeoutMs ?? 60_000, maxBuffer: 32 * 1024 * 1024, cwd: opts.cwd, env: { ...process.env, NO_COLOR: "1" } },
        (err, stdout, stderr) => {
          if (!err) return resolvePromise(stdout);
          if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return reject(new UserError(sbxMissingHint(this.bin), 503));
          }
          reject(new UserError(cliError(stderr || stdout || err.message), 502));
        },
      );
      if (opts.stdin !== undefined) child.stdin?.end(opts.stdin);
      else child.stdin?.end();
    });
  }

  private async json<T>(args: string[], opts: RunOptions = {}): Promise<T> {
    const out = await this.run([...args, "--json"], opts);
    try {
      return JSON.parse(out) as T;
    } catch {
      throw new UserError(`sbx returned invalid JSON for "${args.join(" ")}"`, 502);
    }
  }

  // ---------------------------------------------------------------- info

  private securityCache?: { at: number; result: Promise<{ security: SbxSecurityStatus; note?: string }> };

  private versionProbe(): Promise<{ security: SbxSecurityStatus; note?: string }> {
    if (this.securityCache && Date.now() - this.securityCache.at < 30_000) return this.securityCache.result;
    const result = this.run(["version"], { timeoutMs: 5000 }).then(
      (output) => ({ security: assessSbxSecurity(output) }),
      (err: Error) => {
        this.securityCache = undefined; // Ask again next time: sbx may be back.
        return { security: assessSbxSecurity(""), note: err.message };
      },
    );
    this.securityCache = { at: Date.now(), result };
    return result;
  }

  /** Reuse one version probe across overview polls; no network or other sbx calls. */
  async securityStatus(): Promise<SbxSecurityStatus> {
    return (await this.versionProbe()).security;
  }

  async info(): Promise<BackendInfo> {
    const base = { id: "sbx", label: "Docker sbx" };
    const { security, note } = await this.versionProbe();
    if (note !== undefined) return { ...base, available: false, note, security };
    const version = security.version;
    try {
      await this.json(["ls"]);
      return { ...base, available: true, version, security };
    } catch (err) {
      return { ...base, available: false, version, security, note: (err as Error).message };
    }
  }

  // ---------------------------------------------------------------- sandboxes

  async listSandboxes(): Promise<Sandbox[]> {
    const rows = await this.json<SbxListRow[]>(["ls"]);
    return rows.map(toSandbox).sort((a, b) => a.name.localeCompare(b.name));
  }

  private async getSandbox(name: string): Promise<Sandbox> {
    const s = (await this.listSandboxes()).find((x) => x.id === name);
    if (!s) throw new UserError(`Sandbox ${name} not found`, 404);
    return s;
  }

  async createSandbox(input: CreateSandboxInput): Promise<Sandbox> {
    const name = checkName(input.name);
    const agent = SBX_AGENTS[input.agent];
    if (!agent) throw new UserError(`Unknown agent "${input.agent}"`);
    const projectPath = await checkProjectPath(input.projectPath);

    if ((await this.listSandboxes()).some((s) => s.id === name)) {
      throw new UserError(`A sandbox named "${name}" already exists`, 409);
    }

    // The MCP set is fixed at creation: attach IntelliJ only if it is registered.
    const mcp = (await this.mcpRegistered()) ? MCP_NAME : "none";
    // Secrets need no per-sandbox wiring: sbx injects global secrets in its proxy.
    const all = input.agentKit ? [input.agentKit, ...input.kits] : input.kits;
    const kitFlags = [...input.kits.flatMap((k) => ["--kit", k.source]), ...(await kitArgFlags(all, (k) => this.inspectKit(k)))];
    await this.run(["create", "--name", name, "--static-mcp", mcp, ...kitFlags, input.agentKit?.source ?? agent, projectPath], {
      timeoutMs: 10 * 60_000,
    });
    if (!input.startNow) await this.run(["stop", name]);
    return this.getSandbox(name);
  }

  async startSandbox(id: string): Promise<Sandbox> {
    await this.getSandbox(id);
    await this.run(["run", "--detach", "--name", id], { timeoutMs: 5 * 60_000 });
    return this.getSandbox(id);
  }

  async stopSandbox(id: string): Promise<Sandbox> {
    await this.getSandbox(id);
    await this.run(["stop", id], { timeoutMs: 2 * 60_000 });
    return this.getSandbox(id);
  }

  async removeSandbox(id: string): Promise<void> {
    await this.getSandbox(id);
    await this.run(["rm", "--force", id], { timeoutMs: 2 * 60_000 });
  }

  // ---------------------------------------------------------------- secrets

  async listSecrets(): Promise<SecretInfo[]> {
    const data = await this.json<SbxSecretList>(["secret", "ls"]);
    const services: SecretInfo[] = (data.secrets ?? [])
      .filter((s) => s.name)
      .map((s) => ({ name: s.name!, scope: s.scope, hint: s.secret ?? "gespeichert", hosts: BUILTIN_SERVICES[s.name!] ?? [], updatedAt: "" }));
    const custom: SecretInfo[] = (data.custom_secrets ?? []).map((s) => ({
      name: s.env || s.placeholder,
      scope: s.scope,
      hint: s.secret ?? "••••",
      hosts: s.targets ?? [],
      updatedAt: "",
    }));
    return [...services, ...custom].sort(
      (a, b) => Number(a.scope !== "global") - Number(b.scope !== "global") || a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name),
    );
  }

  /** ["--sandbox", name] for a sandbox scope; the sandbox must exist. */
  private async scopeArgs(scope: string): Promise<string[]> {
    if (scope === "global") return [];
    await this.getSandbox(scope);
    return ["--sandbox", scope];
  }

  async setSecret(name: string, value: string, hosts: string[], scope = "global"): Promise<SecretInfo> {
    name = name.trim();
    if (value.length < 8) throw new UserError("The value must be at least 8 characters long");
    const service = name.toLowerCase();
    const scopeArgs = await this.scopeArgs(scope);
    const isService = Boolean(BUILTIN_SERVICES[service]) && hosts.length === 0;

    if (isService) {
      await this.run(["secret", "set", service, ...scopeArgs, "--force"], { stdin: value });
    } else {
      if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(name)) {
        throw new UserError("Name: an uppercase environment variable, e.g. NEXUS_TOKEN (or an sbx service like github, without hosts)");
      }
      const cleanHosts = hosts.map((h) => h.trim()).filter(Boolean);
      if (cleanHosts.length === 0) throw new UserError("Please enter at least one host the secret may be sent to");
      for (const h of cleanHosts) checkHostPattern(h);
      // set-custom has no update by name: drop an older secret with the same env in this scope first.
      const old = await this.findCustom(name, scope);
      if (old) await this.run(["secret", "rm", "--placeholder", old.placeholder, ...scopeArgs, "--force"]);
      await this.run(["secret", "set-custom", ...scopeArgs, ...cleanHosts.flatMap((h) => ["--host", h]), "--env", name, "--value-stdin"], {
        stdin: value,
      });
    }
    const wanted = isService ? service : name;
    const found = (await this.listSecrets()).find((s) => s.name === wanted && s.scope === scope);
    if (!found) throw new UserError("The secret was saved but does not show up in sbx secret ls", 502);
    return found;
  }

  private async findCustom(name: string, scope: string) {
    const data = await this.json<SbxSecretList>(["secret", "ls"]);
    return (data.custom_secrets ?? []).find((s) => s.scope === scope && (s.env === name || s.placeholder === name));
  }

  async removeSecret(name: string, scope = "global"): Promise<void> {
    const data = await this.json<SbxSecretList>(["secret", "ls"]);
    const scopeArgs = scope === "global" ? [] : ["--sandbox", scope];
    if ((data.secrets ?? []).some((s) => s.scope === scope && s.name === name)) {
      await this.run(["secret", "rm", name, ...scopeArgs, "--force"]);
      return;
    }
    const custom = await this.findCustom(name, scope);
    if (!custom) throw new UserError(`Secret ${name} not found`, 404);
    await this.run(["secret", "rm", "--placeholder", custom.placeholder, ...scopeArgs, "--force"]);
  }

  // ---------------------------------------------------------------- network

  async listDomains(): Promise<AllowedDomain[]> {
    const { rules } = await this.json<{ rules: SbxRule[] }>(["policy", "ls"]);
    const out = new Map<string, AllowedDomain>();
    for (const r of rules) {
      if (r.resource_type !== "network" || r.decision !== "allow" || r.scope !== "global") continue;
      const builtin = r.provenance?.created_via === "default" || !r.editable;
      for (const domain of r.resources ?? []) {
        if (domain === "**") continue;
        if (out.has(domain) && !builtin) continue;
        const note = builtin ? (RULE_LABELS[r.id] ?? r.name) : this.domainNotes.get(domain);
        out.set(domain, { domain, note, builtin });
      }
    }
    return [...out.values()].sort((a, b) => Number(a.builtin) - Number(b.builtin) || a.domain.localeCompare(b.domain));
  }

  async addDomain(domain: string, note?: string): Promise<AllowedDomain> {
    domain = domain.trim().toLowerCase();
    checkHostPattern(domain);
    if (domain === "**" || domain === "*") throw new UserError("Allowing everything is deliberately not possible from the UI");
    await this.run(["policy", "allow", "network", domain]);
    if (note) this.domainNotes.set(domain, note);
    return { domain, note, builtin: false };
  }

  async removeDomain(domain: string): Promise<void> {
    const { rules } = await this.json<{ rules: SbxRule[] }>(["policy", "ls"]);
    const own = rules.find(
      (r) => r.resource_type === "network" && r.decision === "allow" && r.scope === "global" && r.editable &&
        r.provenance?.created_via !== "default" && r.resources?.includes(domain),
    );
    if (!own) {
      const isDefault = rules.some((r) => r.resources?.includes(domain));
      throw new UserError(isDefault ? `${domain} belongs to an sbx default rule and cannot be removed here` : `${domain} is not allowed`, isDefault ? 400 : 404);
    }
    await this.run(["policy", "rm", "network", "--id", own.id, "--force"]);
    this.domainNotes.delete(domain);
  }

  async networkLog(opts: { limit: number; onlyBlocked: boolean }): Promise<NetworkEvent[]> {
    const limit = Math.max(1, Math.min(opts.limit || 100, 1000));
    const data = await this.json<{ allowed?: SbxLogRow[]; blocked?: SbxLogRow[] }>(["policy", "log", "--type", "network", "--limit", String(limit)]);
    const map = (row: SbxLogRow, action: NetworkEvent["action"]): NetworkEvent => ({
      time: row.last_seen,
      sandboxId: row.sandbox_id,
      sandboxName: row.sandbox_id,
      method: row.proxy_type === "network" ? "DNS" : "CONNECT",
      host: row.host,
      path: row.count > 1 ? `${row.count}×` : "",
      action,
      reason: action === "blocked" ? row.reason || row.rule : undefined,
    });
    const events = [
      ...(data.blocked ?? []).map((r) => map(r, "blocked")),
      ...(opts.onlyBlocked ? [] : (data.allowed ?? []).map((r) => map(r, "allowed"))),
    ];
    return events.sort((a, b) => b.time.localeCompare(a.time)).slice(0, limit);
  }

  // ---------------------------------------------------------------- kits

  async inspectKit(kit: KitRef): Promise<KitInfo> {
    const args = Object.entries(kit.args).flatMap(([k, v]) => ["--kit-arg", `${k}=${v}`]);
    const raw = await this.json<SbxKit>(["kit", "inspect", kit.source, ...args], { timeoutMs: 2 * 60_000 });
    return toKitInfo(kit.source, raw);
  }

  async listKitSettings(): Promise<KitSetting[]> {
    const rows = await this.json<KitSetting[]>(["settings", "ls"]);
    // A setting this sbx version does not know is left out.
    return KIT_SETTING_KEYS.flatMap((key) => rows.filter((r) => r.key === key))
      .map(({ key, value, default: def, source, description }) => ({ key, value, default: def, source, description }));
  }

  async setKitSetting(key: KitSettingKey, value: unknown): Promise<KitSetting[]> {
    await this.run(["settings", "set", checkSettingKey(key), encodeSetting(key, value)]);
    return this.listKitSettings();
  }

  async resetKitSetting(key: KitSettingKey): Promise<KitSetting[]> {
    await this.run(["settings", "unset", checkSettingKey(key)]);
    return this.listKitSettings();
  }

  // ---------------------------------------------------------------- environment file

  async readEnvFile(dir: string): Promise<EnvFile> {
    return readEnvFile(await checkProjectPath(dir));
  }

  async writeEnvFile(dir: string, content: string, previous: string | null): Promise<EnvFile> {
    return writeEnvFile(await checkProjectPath(dir), content, previous);
  }

  async planEnvFile(dir: string): Promise<EnvPlan> {
    // Run in the folder instead of passing the path: only then sbx also applies the defaults in ~/.sbxenv.yaml.
    const cwd = await checkProjectPath(dir);
    try {
      return { ok: true, text: (await this.run(["env", "plan"], { cwd })).trim() };
    } catch (err) {
      return { ok: false, text: (err as Error).message };
    }
  }

  async checkEnvStart(dir: string): Promise<EnvStart> {
    const cwd = await checkProjectPath(dir);
    const { path, exists } = await readEnvFile(cwd);
    if (!exists) return { path, exists };
    const plan = (...args: string[]) => this.run(["env", "plan", ...args], { cwd, timeoutMs: 2 * 60_000 });
    let declared: string, actual: string;
    try {
      [declared, actual] = await Promise.all([plan("--name", PROBE_NAME), plan()]);
    } catch (err) {
      return { path, exists, ok: false, error: (err as Error).message };
    }
    const fresh = envStart(path, declared, actual, null);
    if (!fresh.exists || !fresh.ok || !(await this.listSandboxes()).some((s) => s.id === fresh.name)) return fresh;
    const sandbox = JSON.parse(await this.run(["inspect", fresh.name, "--format", "json"])) as SbxInspect;
    return envStart(path, declared, actual, sandbox);
  }

  /** Sandboxes that are waited for; a second start of the same one replaces the first. */
  private readonly ideWaits = new Map<string, symbol>();

  async loadIdeAccess(name: string, create: boolean): Promise<void> {
    if (!(await this.mcpRegistered())) return;
    const load = () => this.run(["mcp", "load", MCP_NAME, "--sandbox", name]);
    if (!create) return void (await load());

    const me = Symbol(name);
    this.ideWaits.set(name, me);
    const rows = async () => this.json<SbxListRow[]>(["ls"]);
    const before = (await rows()).find((r) => r.name === name)?.id;
    // The user first reads and confirms the plan, then sbx may have to download the image.
    for (const end = Date.now() + 20 * 60_000; Date.now() < end && this.ideWaits.get(name) === me; ) {
      const row = (await rows().catch(() => [])).find((r) => r.name === name);
      if (row && row.id !== before && row.status === "running") {
        await load();
        break;
      }
      await new Promise((ok) => setTimeout(ok, 2000).unref());
    }
    if (this.ideWaits.get(name) === me) this.ideWaits.delete(name);
  }

  // ---------------------------------------------------------------- IntelliJ MCP

  private async mcpServers(): Promise<string[]> {
    return (await this.json<{ name: string }[]>(["mcp", "ls"])).map((x) => x.name);
  }

  /** Only the filtered server counts; "idea" and "idea-safe" must never be loaded together. */
  private async mcpRegistered(): Promise<boolean> {
    return (await this.mcpServers()).includes(MCP_NAME);
  }

  async getMcpSettings(): Promise<McpSettings> {
    const servers = await this.mcpServers();
    const enabled = servers.includes(MCP_NAME);
    let ideEndpoint = DEFAULT_IDE_ENDPOINT;
    if (enabled) {
      const text = await this.run(["mcp", "inspect", MCP_NAME]);
      ideEndpoint = text.match(/URL:\s*(\S+)/)?.[1] ?? ideEndpoint;
    }
    return {
      enabled,
      ideEndpoint,
      groups: pluginPolicy(),
      managedBy: {
        name: "IntelliJ plugin \"Agent Sandbox\"",
        note: enabled
          ? "The filtered access idea-safe is registered. The plugin decides which tools are allowed."
          : "Not set up yet: register the IDE access with sbx in the IntelliJ tool window \"Agent Sandbox\".",
      },
      unfilteredRegistered: servers.includes(UNFILTERED_MCP_NAME),
    };
  }

  async updateMcpSettings(
    patch: Parameters<SandboxBackend["updateMcpSettings"]>[0],
  ): Promise<McpSettings> {
    if (patch.removeUnfiltered) {
      if ((await this.mcpServers()).includes(UNFILTERED_MCP_NAME)) await this.run(["mcp", "rm", UNFILTERED_MCP_NAME, "--force"]);
      return this.getMcpSettings();
    }
    throw new UserError(
      "IDE access is set up in the IntelliJ plugin (tool window \"Agent Sandbox\"), which also holds the token and the allowlist.",
      400,
    );
  }
}

/** What the plugin's allowlist lets through, in the UI's group shape (read-only). */
function pluginPolicy(): McpToolGroup[] {
  const g = (id: string, label: string, description: string, tools: string[], allowed: boolean, risky = false): McpToolGroup => ({
    id, label, description, tools, allowed, risky,
  });
  return [
    g("navigation", "Search & navigation", "Find symbols, files and text, symbol info, call analysis.", ["search_symbol", "search_text", "search_regex", "search_file", "get_symbol_info", "analyze_calls"], true),
    g("inspections", "Problems & lint", "Read the IDE's errors and warnings.", ["get_file_problems", "lint_files"], true),
    g("refactoring", "Refactorings", "Rename, optimize imports, reformat.", ["rename_refactoring", "optimize_imports", "reformat_file"], true),
    g("read", "Read files & project info", "Read files, modules, dependencies, Git status.", ["read_file", "get_project_modules", "get_project_dependencies", "git_status"], true),
    g("build", "Build & Coverage", "Runs on your Mac with your permissions.", ["build_project", "coverage_run_configuration"], false, true),
    g("terminal", "Terminal", "Runs commands directly on your Mac, outside the sandbox.", ["execute_terminal_command"], false, true),
    g("run-configs", "Run configurations & debugger", "Starts programs on your Mac with your permissions.", ["execute_run_configuration", "xdebug_start_debugger_session"], false, true),
    g("database", "Databases & inspection.kts", "Uses stored database credentials or runs scripts in the IDE.", ["execute_sql_query", "run_inspection_kts"], false, true),
  ];
}

export const createSbxBackend = (): SbxBackend => new SbxBackend();

// ------------------------------------------------------------------ helpers

interface SbxListRow {
  name: string;
  id: string;
  agent: string;
  status: string;
  last_used_at?: string;
  created_at: string;
  workspaces?: string[];
  effective_working_dir?: string;
}

interface SbxSecretList {
  secrets?: { scope: string; type?: string; name?: string; secret?: string }[];
  custom_secrets?: { scope: string; targets?: string[]; env?: string; placeholder: string; secret?: string }[];
}

interface SbxRule {
  id: string;
  name: string;
  scope: string;
  resource_type: string;
  decision: "allow" | "deny";
  resources?: string[];
  editable?: boolean;
  provenance?: { created_via?: string };
}

interface SbxLogRow {
  sandbox_id: string;
  host: string;
  proxy_type: string;
  rule?: string;
  reason?: string;
  count: number;
  last_seen: string;
}

export interface SbxKit {
  name: string;
  kind: string;
  displayName?: string;
  description?: string;
  args?: Record<string, { default?: string; required?: boolean; description?: string; enum?: string[] }>;
  permissions?: { network?: { allow?: string[] } };
  setup?: { install?: { command: string; description?: string }[] };
}

export function toKitInfo(source: string, kit: SbxKit): KitInfo {
  return {
    source,
    name: kit.name,
    kind: kit.kind,
    description: kit.description || kit.displayName || "",
    domains: kit.permissions?.network?.allow ?? [],
    installs: (kit.setup?.install ?? []).map((i) => i.description || i.command.slice(0, 200)),
    args: Object.entries(kit.args ?? {}).map(([name, a]) => ({
      name, default: a.default, required: Boolean(a.required), description: a.description, options: a.enum,
    })),
  };
}

function toSandbox(row: SbxListRow): Sandbox {
  const status = (["running", "stopped", "starting", "stopping"] as const).includes(row.status as never)
    ? (row.status as SandboxStatus)
    : "error";
  return {
    id: row.name,
    name: row.name,
    agent: AGENT_BY_SBX[row.agent] ?? "claude-code",
    projectPath: row.workspaces?.[0] ?? row.effective_working_dir ?? "",
    status,
    createdAt: row.created_at,
    startedAt: status === "running" ? row.last_used_at : undefined,
    detail: AGENT_BY_SBX[row.agent] ? (status === "error" ? `sbx status: ${row.status}` : undefined) : `Agent in sbx: ${row.agent}`,
  };
}

function cliError(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const err = lines.find((l) => l.startsWith("error:"))?.replace(/^error:\s*/, "");
  const hint = lines.find((l) => l.startsWith("try:"))?.replace(/^try:\s*/, "");
  const msg = err ?? lines.at(-1) ?? "sbx call failed";
  return hint ? `${msg} (Hint: ${hint})` : msg;
}

function checkHostPattern(host: string) {
  if (!/^(\*\*?\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/i.test(host)) {
    throw new UserError(`Invalid host "${host}" (allowed e.g. api.example.com, *.example.com, host:8443)`);
  }
}

/** Only real project folders: inside the home directory, never the home directory itself. */
export async function checkProjectPath(input: string): Promise<string> {
  if (!input) throw new UserError("Please choose a project folder");
  const home = homedir();
  const expanded = input === "~" ? home : input.startsWith("~/") ? resolve(home, input.slice(2)) : input;
  if (!isAbsolute(expanded)) throw new UserError("The project folder must be an absolute path");
  const path = resolve(expanded);
  if (path === home || !path.startsWith(home + "/")) {
    throw new UserError("Only project folders below your home directory, not the home directory itself");
  }
  const st = await stat(path).catch(() => null);
  if (!st?.isDirectory()) throw new UserError(`Folder ${path} does not exist`);
  return path;
}
