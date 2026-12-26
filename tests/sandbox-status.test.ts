import { afterEach, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { sandboxMirror } from "../bin/sandboxes.mjs";
import { sandboxStatus } from "@/lib/sandbox-status";
import { GET } from "@/app/api/sandboxes/route";
import { sessionHref, ALL_PROJECTS } from "@/lib/projects";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("reports discovery, import limits, read errors and offline snapshots separately", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let state = "running";
  const mirror = sandboxMirror(
    [],
    async (args: string[]) => {
      if (state === "unavailable") throw Error();
      if (args[0] === "ls")
        return Buffer.from(
          JSON.stringify([
            {
              agent: "claude",
              name: "dev",
              status: state === "failed" ? "running" : state,
            },
            { agent: "opencode", name: "other", status: "running" },
          ]),
        );
      if (state === "failed") throw Error();
      return Buffer.from(
        args.length === 5
          ? "10.0 4 project/one.jsonl\0" + "11.0 35000000 project/large.jsonl\0"
          : "test",
      );
    },
    true,
  );
  try {
    const status = () => sandboxStatus(mirror.manifest);
    expect((await status()).state).toBe("starting");
    await mirror.refresh();
    expect(await status()).toEqual({
      state: "ready",
      auto: true,
      rows: [{ name: "dev", state: "online", count: 1, limited: true }],
    });
    state = "failed";
    await mirror.refresh();
    expect((await status()).rows[0]).toMatchObject({
      state: "failed",
      count: 1,
    });
    state = "stopped";
    await mirror.refresh();
    expect((await status()).rows[0]).toMatchObject({
      state: "offline",
      count: 1,
    });
    state = "unavailable";
    await mirror.refresh();
    expect(await status()).toMatchObject({
      state: "unavailable",
      rows: [{ count: 1 }],
    });
    state = "running";
    await mirror.refresh();
    expect((await status()).rows[0].state).toBe("online");
  } finally {
    mirror.close();
  }
});

it("serves only local, path-free status and never returns raw transcript fields", async () => {
  const mirror = sandboxMirror(["dev"], async () => Buffer.from("[]"));
  try {
    vi.stubEnv("AGENT_DASHBOARD_SBX_MANIFEST", mirror.manifest);
    const request = (host: string) =>
      new Request("http://localhost/api/sandboxes", { headers: { host } });
    expect((await GET(request("example.com"))).status).toBe(403);
    const crossSite = request("localhost:3744");
    crossSite.headers.set("sec-fetch-site", "cross-site");
    expect((await GET(crossSite)).status).toBe(403);
    writeFileSync(
      mirror.manifest + ".status",
      JSON.stringify({
        state: "ready",
        auto: false,
        rows: [
          {
            name: "dev",
            count: 0,
            state: "offline",
            source: "private",
            text: "secret",
          },
        ],
      }),
    );
    const response = await GET(request("localhost:3744"));
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      state: "ready",
      auto: false,
      rows: [{ name: "dev", count: 0, state: "offline", limited: false }],
    });
    writeFileSync(mirror.manifest + ".status", "{");
    expect((await sandboxStatus()).state).toBe("unavailable");
  } finally {
    mirror.close();
  }
});
it("keeps discovery opt-in and clears project selection for direct links", async () => {
  expect((await sandboxStatus("")).state).toBe("off");
  expect(sessionHref(undefined, ALL_PROJECTS, "sbx:dev")).toBe(
    "/?project=all&env=sbx%3Adev",
  );
});
