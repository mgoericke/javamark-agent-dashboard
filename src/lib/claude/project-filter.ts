import os from "node:os";
import { listSessions, sandboxSources } from "./store";
import { listProjects, matchesProject, resolveProjectFilter } from "../projects";

/** Default project filter from `--project` (AGENT_DASHBOARD_PROJECT). */
export const defaultProject = () => process.env.AGENT_DASHBOARD_PROJECT?.trim() || undefined;

/** All sessions, the filter in effect for `param` (?project=), the matching sessions and the project list. */
export async function sessionsFor(param: string | null | undefined, env?: string | null) {
  const [items, sources] = await Promise.all([listSessions(), sandboxSources()]);
  const origin = (s: (typeof items)[number]) => s.sandbox ? "sbx:" + s.sandbox : "host";
  const environment = env === "host" || env?.startsWith("sbx:") ? env : undefined;
  const all = environment ? items.filter(s => origin(s) === environment) : items;
  const counts = new Map<string, number>();
  for (const s of items) counts.set(origin(s), (counts.get(origin(s)) ?? 0) + 1);
  const environments = [
    { value: "", label: "All environments", count: items.length },
    { value: "host", label: "Host", count: counts.get("host") ?? 0 },
    ...sources.map(({name, online}) => ({
      value: "sbx:" + name, label: name + (online ? "" : " (offline)"), count: counts.get("sbx:" + name) ?? 0,
    })),
  ];
  if (environment && !environments.some(e => e.value === environment)) {
    environments.push({value: environment, label: environment.slice(4) + " (unavailable)", count: 0});
  }
  const filter = resolveProjectFilter(param, defaultProject());
  return {
    all, environment, environments,
    filter,
    sessions: filter ? all.filter((s) => matchesProject(s, filter)) : all,
    projects: listProjects(all, os.homedir()),
  };
}
