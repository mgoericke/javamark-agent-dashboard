// Copied from javamark-agent-sandbox (web-ui/src/kits.ts, commit 9f132cf), Copyright 2026 Mark Göricke.
// Licensed under the Apache License 2.0, see LICENSE and NOTICE.md in src/lib/agent-sandbox.
// Changes: this header and one turbopackIgnore comment.

import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { UserError, type AgentType, type EnvFile, type KitInfo, type KitRef, type KitSettingKey } from "./backend/types.ts";

/**
 * sbx kits: references, the settings that restrict them, and the environment
 * file. Everything here is plain parsing and file access; sbx stays the one
 * that decides which kits are allowed.
 */

// ------------------------------------------------------------------ references

const ARG = /^[A-Za-z_][\w-]*=/;

/** One kit per line: `source [name=value …]`. Values cannot contain spaces. */
export function parseKitLine(line: string): KitRef {
  const args: Record<string, string> = {};
  let rest = line.trim();
  // Take name=value words from the end; what is left is the source, which may contain spaces.
  for (let m; (m = rest.match(/^(.*\S)\s+(\S+)$/s)) && ARG.test(m[2]!); rest = m[1]!) {
    const eq = m[2]!.indexOf("=");
    args[m[2]!.slice(0, eq)] ??= m[2]!.slice(eq + 1);
  }
  return { source: checkKitSource(rest), args };
}

export function parseKitLines(lines: unknown): KitRef[] {
  if (lines === undefined || lines === null) return [];
  if (!Array.isArray(lines)) throw new UserError("kits must be a list");
  return lines.map(String).filter((l) => l.trim()).map(parseKitLine);
}

/** A source sbx understands, safe to pass as an argument. Local kits become absolute paths. */
export function checkKitSource(source: string): string {
  if (!source) throw new UserError("Please enter a kit source, e.g. docker.io/org/kit:1.0");
  // --kit is a comma-separated list flag in sbx, so commas and quotes would split the reference.
  if (source.startsWith("-") || /[,"\x00-\x1f]/.test(source)) throw new UserError(`Invalid kit source "${source}"`);
  if (source === "~" || source.startsWith("~/")) return homedir() + source.slice(1);
  if (source.startsWith("/")) return source;
  if (/^\.{1,2}(\/|$)/.test(source)) throw new UserError(`Local kits need an absolute path or ~/…, not "${source}"`);
  if (/\s/.test(source)) throw new UserError(`Invalid kit source "${source}" (arguments are written as name=value)`);
  if (source.includes("://") && !/^(git\+https|git\+ssh|oci):\/\//.test(source)) {
    throw new UserError(`Unsupported kit source "${source}" (registry reference, git+https://, git+ssh:// or a local path)`);
  }
  return source;
}

/** `--kit-arg` flags. Arguments are bound to their kit by the kit's own name, as sbx reports it. */
export async function kitArgFlags(kits: KitRef[], inspect: (kit: KitRef) => Promise<KitInfo>): Promise<string[]> {
  const flags: string[] = [];
  for (const kit of kits) {
    const entries = Object.entries(kit.args);
    if (!entries.length) continue;
    const { name } = await inspect(kit);
    for (const [k, v] of entries) flags.push("--kit-arg", `${name}.${k}=${v}`);
  }
  return flags;
}

// ------------------------------------------------------------------ settings

export const KIT_SETTING_KEYS: KitSettingKey[] = [
  "kit.allowedSources",
  "kit.allowLocalKits",
  "kit.requireSignature",
  "kit.trustedSigners",
  "platform.images.registryMirror",
];

export function checkSettingKey(key: string): KitSettingKey {
  if (!KIT_SETTING_KEYS.includes(key as KitSettingKey)) throw new UserError(`Unknown kit setting "${key}"`, 404);
  return key as KitSettingKey;
}

/** The value as `sbx settings set` expects it. */
export function encodeSetting(key: KitSettingKey, value: unknown): string {
  switch (key) {
    case "kit.allowLocalKits":
    case "kit.requireSignature":
      if (typeof value !== "boolean") throw new UserError(`${key} must be true or false`);
      return String(value);
    case "kit.allowedSources": {
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) throw new UserError("Allowed sources must be a list");
      const list = [...new Set(value.map((v) => v.trim()).filter(Boolean))];
      const bad = list.find((v) => /[\s"]|:\/\//.test(v));
      if (bad) throw new UserError(`Invalid source "${bad}" (a prefix without https://, e.g. ghcr.io/my-org/)`);
      return JSON.stringify(list);
    }
    case "kit.trustedSigners": {
      const ok = Array.isArray(value) && value.every((v) =>
        v && typeof v === "object" && !Array.isArray(v) && (v.key || ((v.identity || v.identityRegexp) && (v.issuer || v.issuerRegexp))));
      if (!ok) throw new UserError('Trusted signers: a JSON list of {"key": "/path/cosign.pub"} or {"identity": "…", "issuer": "…"}');
      return JSON.stringify(value);
    }
    case "platform.images.registryMirror": {
      const v = typeof value === "string" ? value.trim() : "";
      if (!/^[a-z0-9][a-z0-9.-]*(:\d{1,5})?(\/[\w.\/-]+)?$/i.test(v)) {
        throw new UserError("Registry mirror: host without https://, e.g. registry.example.com/docker-remote");
      }
      return v;
    }
  }
}

// ------------------------------------------------------------------ environment file

export const ENV_FILE = "sbxenv.yaml";
/** What sbx calls the built-in agents. */
export const SBX_AGENTS: Record<AgentType, string> = { "claude-code": "claude", codex: "codex", opencode: "opencode" };

export function checkName(name: string): string {
  name = (name ?? "").trim();
  if (!/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(name) || name === "default") {
    throw new UserError("Name: lowercase letters, digits and hyphens only (2 to 63 characters)");
  }
  return name;
}

const MAX_ENV_FILE = 48 * 1024;

/** JSON strings are valid YAML, so quoting this way is safe for any input. */
const q = JSON.stringify;

export function envTemplate(name: string, agent: string, kits: KitRef[] = []): string {
  const kitLines = kits.flatMap((k) => {
    const args = Object.entries(k.args);
    if (!args.length) return [`  - ${q(k.source)}`];
    return [`  - source: ${q(k.source)}`, "    args:", ...args.map(([a, v]) => `      ${q(a)}: ${q(v)}`)];
  });
  return [
    "# sbx environment file: https://docs.docker.com/ai/sandboxes/configuration/environment-files/",
    'schemaVersion: "1"',
    `name: ${q(name)}`,
    "# A built-in agent (claude, codex, opencode) or the reference of an agent kit.",
    `agent: ${q(agent)}`,
    "workspace: .",
    ...(kitLines.length ? ["kits:", ...kitLines] : ["# kits:", "#   - docker.io/my-org/my-mixin:1.0"]),
    "# additionalWorkspaces:",
    "#   - path: ../shared-docs",
    "#     readOnly: true",
    "",
  ].join("\n");
}

/**
 * The project folder is writable for agents, so the file may be a link planted
 * by one. Only a regular file is ever read or written.
 */
export async function readEnvFile(dir: string): Promise<EnvFile> {
  const path = join(dir, ENV_FILE);
  const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw new UserError(`${path} is not readable`);
  });
  if (!st) return { path, exists: false, content: "" };
  if (!st.isFile()) throw new UserError(`${path} is not a regular file`);
  if (st.size > MAX_ENV_FILE) throw new UserError(`${path} is too large to edit here`);
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return { path, exists: true, content: await fh.readFile("utf8") };
  } finally {
    await fh.close();
  }
}

/** Saves only if the file still has the content the user started from ([previous]; null = no file). */
export async function writeEnvFile(dir: string, content: string, previous: string | null): Promise<EnvFile> {
  if (Buffer.byteLength(content) > MAX_ENV_FILE) throw new UserError("The environment file is too large", 413);
  const now = await readEnvFile(dir);
  if ((now.exists ? now.content : null) !== previous) {
    throw new UserError(`${now.path} was changed in the meantime. Reload it first.`, 409);
  }
  const flags = constants.O_WRONLY | constants.O_NOFOLLOW | (now.exists ? constants.O_TRUNC : constants.O_CREAT | constants.O_EXCL);
  const fh = await open(/*turbopackIgnore: true*/ now.path, flags, 0o644);
  try {
    await fh.writeFile(content);
  } finally {
    await fh.close();
  }
  return { path: now.path, exists: true, content };
}
