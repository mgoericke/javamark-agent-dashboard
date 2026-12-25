import { readFile } from "node:fs/promises";

export interface SandboxStatus {
  state: "off" | "starting" | "ready" | "unavailable";
  auto: boolean;
  rows: {
    name: string;
    state: "online" | "offline" | "failed";
    count: number;
    limited: boolean;
  }[];
}

// Read the CLI's small status snapshot. Never send manifest paths or transcripts.
export async function sandboxStatus(
  manifest = process.env.AGENT_DASHBOARD_SBX_MANIFEST,
): Promise<SandboxStatus> {
  if (!manifest) return { state: "off", auto: false, rows: [] };
  try {
    const { state, auto, rows } = JSON.parse(
      await readFile(/*turbopackIgnore: true*/ manifest + ".status", "utf8"),
    );
    if (
      !["starting", "ready", "unavailable"].includes(state) ||
      typeof auto !== "boolean" ||
      !Array.isArray(rows)
    )
      throw Error("Invalid status");
    return {
      state,
      auto,
      rows: rows.map(({ name, state, count, limited }) => {
        if (
          typeof name !== "string" ||
          !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/.test(name) ||
          !["online", "offline", "failed"].includes(state) ||
          !Number.isSafeInteger(count) ||
          count < 0
        )
          throw Error("Invalid sandbox");
        return { name, state, count, limited: limited === true };
      }),
    };
  } catch {
    return { state: "unavailable", auto: false, rows: [] };
  }
}
