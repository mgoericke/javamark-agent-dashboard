// Copied from javamark-agent-sandbox (web-ui/src/envstart.ts, commit 9f132cf), Copyright 2026 Mark Göricke.
// Licensed under the Apache License 2.0, see LICENSE and NOTICE.md in src/lib/agent-sandbox.
// Only this header was added.

import type { EnvStart } from "./backend/types.ts";

/**
 * Starting a project from its sbxenv.yaml: what the file sets up, and what of it
 * an existing sandbox does not have yet.
 *
 * sbx has no machine-readable plan, so this reads the text of `sbx env plan`.
 * Names and commands in it are escaped by sbx and cannot fake further lines.
 * The result is only for display: sbx shows its own plan in the terminal and asks.
 *
 * Mirrored by the plugin's EnvStart.kt.
 */

/** A name no sandbox has: planning under it lists everything the file declares, not only changes. */
export const PROBE_NAME = "agent-sandbox-plan-probe";

export interface PlanItem {
  section: string;
  mark: string;
  title: string;
  /** What sbx says about the item, e.g. "waits for the next create". */
  note: string;
  details: string[];
}

const NOTE = /^(.*) — ((?:waits for|applies on|waiting for|directory created|no longer declared|present,|recorded as|unchanged|already exists|environment file mounted).*)$/;

export function parsePlan(text: string): PlanItem[] {
  const items: PlanItem[] = [];
  let section = "";
  for (const line of text.split("\n")) {
    const item = line.match(/^  ([+~!>-]) (.*)$/);
    if (/^[A-Z][A-Z ]*$/.test(line)) section = line;
    else if (!line.trim()) continue;
    // The summary at the end is indented like the items, but has no section of its own.
    else if (/^  \d+ to add/.test(line)) break;
    else if (item) {
      const [, title = item[2]!, note = ""] = item[2]!.match(NOTE) ?? [];
      items.push({ section, mark: item[1]!, title, note, details: [] });
    } else if (line.startsWith("      ")) items.at(-1)?.details.push(line.trim());
  }
  return items;
}

const planName = (text: string) => text.match(/^  Name:\s+(\S+)$/m)?.[1] ?? "";

const detail = (i: PlanItem, key: string) => i.details.find((d) => d.startsWith(`${key}: `))?.slice(key.length + 2);

/** What `sbx inspect --format json` tells about a sandbox, as far as it is needed here. */
export interface SbxInspect {
  agent?: string;
  state?: string;
  kits?: string[] | null;
  workspace?: string;
  additional_workspaces?: { dir: string; target?: string }[] | null;
  host_mounts?: { container_target: string; host_path: string; read_only?: boolean }[] | null;
}

const withoutVersion = (ref: string) => ref.replace(/@sha256:.*$/, "").replace(/:[^/:]*$/, "");

/** [declared] is the plan under PROBE_NAME, [actual] the one for the real sandbox, [sandbox] null if there is none. */
export function envStart(path: string, declared: string, actual: string, sandbox: SbxInspect | null): EnvStart {
  const all = parsePlan(declared);
  const of = (section: string) => all.filter((i) => i.section === section);
  const agent = of("SANDBOX").map((i) => detail(i, "agent")).find(Boolean) ?? "";
  const kits = of("KITS").map((i) => i.title);
  const folders = of("WORKSPACES").map((i) => ({
    path: i.title, target: detail(i, "target") ?? i.title, readOnly: detail(i, "readOnly") === "true",
  }));
  const hostCommands = [
    ...of("LIFECYCLE").map((i) => i.title),
    ...[...of("SECRETS"), ...of("MCP SERVERS")].flatMap((i) => {
      const command = detail(i, "command");
      return command ? [`${i.title}: ${command}`] : [];
    }),
  ];
  // Never claim that nothing runs here when sbx says otherwise.
  if (!hostCommands.length && declared.includes("runs commands on this machine")) hostCommands.push("see the full plan");

  const result: EnvStart = {
    path, exists: true, ok: true, plan: actual.trim(), name: planName(actual), agent, kits,
    folders: folders.map((f) => `${f.path}${f.target === f.path ? "" : ` at ${f.target}`}${f.readOnly ? " (read-only)" : ""}`),
    ports: of("PORTS").map((i) => port(i)),
    options: of("SANDBOX").flatMap((i) => i.details).filter((d) => d.startsWith("sandboxOptions.")).map((d) => d.slice("sandboxOptions.".length)),
    hostCommands,
  };
  if (!sandbox) return result;

  const now = parsePlan(actual);
  const foreign = now.find((i) => i.section === "SANDBOX" && i.note.startsWith("already exists") && detail(i, "workspace"));
  const workspace = sandbox.workspace ?? "";
  if (foreign || (workspace && !folders.some((f) => f.path === workspace))) {
    return { ...result, conflict: workspace || "another project" };
  }

  // Once approved, sbx no longer mentions added folders and removed kits, so compare those with the sandbox itself.
  const differences: string[] = [];
  const [workload = "", ...installed] = sandbox.kits ?? [];
  if (agent && agent !== sandbox.agent && withoutVersion(agent) !== withoutVersion(workload)) {
    differences.push(`Agent ${agent} (the sandbox has ${sandbox.agent})`);
  }
  for (const k of kits) if (!installed.includes(k)) differences.push(`Kit ${k}`);
  for (const k of installed) if (!kits.includes(k)) differences.push(`Without kit ${k}`);
  const mounts = sandbox.host_mounts ?? [];
  folders.forEach((f, i) => {
    const mounted = mounts.some((m) => m.host_path === f.path && m.container_target === f.target && Boolean(m.read_only) === f.readOnly);
    if (!mounted) differences.push(`Folder ${result.folders[i]}`);
  });
  for (const w of sandbox.additional_workspaces ?? []) {
    if (!w.dir.endsWith("sbxenv.yaml") && !folders.some((f) => f.path === w.dir)) differences.push(`Without folder ${w.dir}`);
  }
  for (const i of now) {
    const pending = i.note.includes("next create");
    if (i.section === "WORKSPACES" || (!pending && !(i.section === "PORTS" && i.note === "no longer declared"))) continue;
    if (i.section === "KITS") {
      if (installed.includes(i.title)) differences.push(`Kit ${i.title}: changed`);
    } else if (i.section === "SANDBOX") {
      // An agent change is already listed above; a new version of the same agent kit only shows up here.
      differences.push(...i.details.filter((d) => d.startsWith("sandboxOptions.")).map((d) => d.slice("sandboxOptions.".length)));
      const change = detail(i, "agent");
      if (change?.includes(" -> ") && !differences.some((d) => d.startsWith("Agent "))) differences.push(`Agent ${change}`);
    } else if (i.section === "PORTS") differences.push(pending ? `Port ${port(i)}` : `Without port ${port(i)}`);
    else if (i.section === "SECRETS") differences.push(`Secret ${i.title}`);
    else differences.push(i.title);
  }
  return {
    ...result,
    sandbox: {
      running: sandbox.state === "running",
      differences,
      fileWritable: now.some((i) => i.note.startsWith("environment file mounted read-write")),
    },
  };
}

function port(i: PlanItem): string {
  const host = detail(i, "host");
  const p = i.title.replace(/\/tcp4?$/, "");
  return host && host !== "ephemeral" ? `${p} (on your Mac: ${host})` : p;
}
