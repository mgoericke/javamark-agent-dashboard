import os from "node:os";
import { listSessions } from "./store";
import { listProjects, matchesProject, resolveProjectFilter } from "../projects";

/** Default project filter from `--project` (AGENT_DASHBOARD_PROJECT). */
export const defaultProject = () => process.env.AGENT_DASHBOARD_PROJECT?.trim() || undefined;

/** All sessions, the filter in effect for `param` (?project=), the matching sessions and the project list. */
export async function sessionsFor(param: string | null | undefined) {
  const all = await listSessions();
  const filter = resolveProjectFilter(param, defaultProject());
  return {
    all,
    filter,
    sessions: filter ? all.filter((s) => matchesProject(s, filter)) : all,
    projects: listProjects(all, os.homedir()),
  };
}
