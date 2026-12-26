/**
 * Project filter: which sessions belong to a project, and the project list for the picker.
 * A project is identified by the session's working directory (cwd).
 */
import { projectName } from "./format";

export interface ProjectRef {
  cwd?: string;
  projectDir?: string;
  lastActivityAt?: string;
  endedAt?: string;
  live?: boolean;
}

export interface ProjectInfo {
  /** Value used in ?project= (the cwd, or the transcript folder name without one). */
  key: string;
  /** Readable name: the folder name, with its parent when two projects share a name. */
  name: string;
  /** Full path for display (home shortened to ~). */
  path: string;
  count: number;
  live: boolean;
  lastActivityAt?: string;
}

/** Value meaning "no filter" in ?project=. */
export const ALL_PROJECTS = "all";

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/[\\/]+$/, "") : p);

export const projectKey = (s: ProjectRef) => (s.cwd ? trimSlash(s.cwd) : s.projectDir ?? "unknown");

/**
 * True when a session belongs to `filter`: its cwd equals the filter or lies below it
 * (`--project .` covers subfolders), or the filter is the project's folder name or
 * Claude Code's transcript folder name.
 */
export function matchesProject(s: ProjectRef, filter?: string): boolean {
  if (!filter || filter === ALL_PROJECTS) return true;
  const f = trimSlash(filter);
  const key = projectKey(s);
  if (key === f || s.projectDir === f) return true;
  if (/[\\/]/.test(f)) return key.startsWith(`${f}/`) || key.startsWith(`${f}\\`);
  return projectName(s.cwd) === f;
}

/** Projects of the given sessions, most recently active first. */
export function listProjects(sessions: ProjectRef[], home?: string): ProjectInfo[] {
  const map = new Map<string, ProjectInfo>();
  for (const s of sessions) {
    const key = projectKey(s);
    const last = s.lastActivityAt ?? s.endedAt;
    const p = map.get(key);
    if (p) {
      p.count++;
      p.live ||= Boolean(s.live);
      if (last && (!p.lastActivityAt || last > p.lastActivityAt)) p.lastActivityAt = last;
    } else {
      const display = s.cwd && home && (key === home || key.startsWith(`${home}/`)) ? `~${key.slice(home.length)}` : key;
      map.set(key, { key, name: s.cwd ? projectName(s.cwd) : key, path: display, count: 1, live: Boolean(s.live), lastActivityAt: last });
    }
  }
  const list = [...map.values()];
  // Same folder name in two places: add the parent folder.
  const seen = new Map<string, number>();
  for (const p of list) seen.set(p.name, (seen.get(p.name) ?? 0) + 1);
  for (const p of list) {
    if ((seen.get(p.name) ?? 0) > 1 && p.key.includes("/")) p.name = p.key.split(/[\\/]/).filter(Boolean).slice(-2).join("/");
  }
  return list.sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? "") || a.name.localeCompare(b.name));
}

/**
 * The filter in effect: ?project= wins ("all" clears it), else the server default
 * (`--project` / AGENT_DASHBOARD_PROJECT).
 */
export function resolveProjectFilter(param: string | null | undefined, serverDefault?: string): string | undefined {
  const v = param?.trim() || serverDefault?.trim();
  if (!v || v === ALL_PROJECTS) return undefined;
  return trimSlash(v);
}

/** Sidebar URL for a session (or none), keeping the project filter. */
export function sessionHref(id: string | undefined, project: string | undefined, environment?: string | null) {
  const q = new URLSearchParams();
  if (project) q.set("project", project);
  if (environment) q.set("env", environment);
  if (id) q.set("s", id);
  const s = q.toString();
  return s ? `/?${s}` : "/";
}
