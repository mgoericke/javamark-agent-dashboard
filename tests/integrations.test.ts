import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  existsSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { integrations } from "@/lib/integrations";

describe("optional host integrations", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "dashboard-check-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const probe = (opts = {}) =>
    integrations({
      home,
      path: join(home, "bin"),
      node: "24.1.0",
      mirror: false,
      ...opts,
    });
  function put(relative: string, body: string) {
    const path = join(home, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body, { mode: 0o700 });
    return path;
  }
  const plugin = ".local/share/javamark-agent-router/plugin";
  const config = ".config/opencode/opencode.json";
  function register() {
    put(
      plugin + "/package.json",
      JSON.stringify({ name: "javamark-agent-router", version: "0.20.0" }),
    );
    put(plugin + "/index.js", "throw Error()");
    return {
      package: join(home, plugin),
      options: { mode: "auto", models: { plan: "private/model" } },
    };
  }

  it("supports hosts without any optional components", async () => {
    const missing = { status: "missing" };
    expect(await probe()).toEqual({
      sbx: missing,
      opencode: missing,
      router: missing,
      plugin: missing,
      sandbox: missing,
      mirror: false,
    });
  });
  it("distinguishes a plugin copy from a registered plugin and excludes settings", async () => {
    const entry = register();
    expect((await probe()).plugin.status).toBe("unregistered");
    put(config, JSON.stringify({ plugins: [entry], token: "secret" }));
    const data = await probe();
    expect(data.plugin).toEqual({ status: "configured", version: "0.20.0" });
    expect(JSON.stringify(data)).not.toMatch(
      /secret|private|model|dashboard-check/,
    );
    expect(data.router.status).toBe("missing");
    put(config, JSON.stringify({ plugins: [entry, entry] }));
    expect((await probe()).plugin.status).toBe("invalid");
  });
  it("reports broken or stale registrations without hiding other tools", async () => {
    put(config, "{invalid");
    expect((await probe()).plugin.status).toBe("invalid");
    put(config, JSON.stringify({ plugins: [join(home, plugin)] }));
    expect((await probe()).plugin.status).toBe("invalid");
    put(
      config,
      JSON.stringify({
        plugins: [{ ...register(), options: { mode: ["auto"], models: {} } }],
      }),
    );
    expect((await probe()).plugin.status).toBe("invalid");
  });
  it("checks explicitly configured checkout names, entry points and Node requirements", async () => {
    const sandboxDir = join(home, "web-ui"),
      routerDir = join(home, "router");
    put(
      "web-ui/package.json",
      JSON.stringify({ name: "agent-sandbox-ui", version: "0.1.0" }),
    );
    put("web-ui/src/cli.ts", "");
    put(
      "router/package.json",
      JSON.stringify({ name: "javamark-agent-router", version: "0.20.0" }),
    );
    const opts = { sandboxDir, routerDir };
    expect((await probe(opts)).router.status).toBe("invalid");
    put("router/dist/cli.js", "");
    expect((await probe({ ...opts, node: "22.17.0" })).sandbox.status).toBe(
      "unsupported",
    );
    expect((await probe({ ...opts, node: "22.18.0" })).sandbox.status).toBe(
      "checkout",
    );
    expect((await probe({ ...opts, node: "22.18.0" })).router.status).toBe(
      "unsupported",
    );
    expect((await probe(opts)).router).toEqual({
      status: "checkout",
      version: "0.20.0",
    });
    expect((await probe({ sandboxDir: routerDir })).sandbox.status).toBe(
      "invalid",
    );
  });
  it.skipIf(process.platform === "win32")(
    "inspects PATH and npm symlinks without executing programs",
    async () => {
      const command = put(
        "Caskroom/sbx/0.57.0/bin/sbx",
        '#!/bin/sh\ntouch "' + join(home, "executed") + '"',
      );
      put("bin/opencode", "");
      symlinkSync(command, join(home, "bin/sbx"));
      put(
        "router/package.json",
        JSON.stringify({ name: "javamark-agent-router", version: "0.20.0" }),
      );
      symlinkSync(
        put("router/dist/cli.js", ""),
        join(home, "bin/javamark-agent-router"),
      );
      const data = await probe({ mirror: true });
      expect(data.sbx).toEqual({ status: "found", version: "0.57.0" });
      expect(data.opencode.status).toBe("found");
      expect(data.router).toEqual({ status: "found", version: "0.20.0" });
      expect(data.mirror).toBe(true);
      expect(existsSync(join(home, "executed"))).toBe(false);
    },
  );

  it("reports alternate config paths without claiming the editor accepts them", async () => {
    const entry = register();
    put(config + "c", "// JSONC");
    expect((await probe()).plugin.status).toBe("unverified");
    put(
      config,
      JSON.stringify({ plugins: [{ ...entry, package: entry.package + "/" }] }),
    );
    expect((await probe()).plugin.status).toBe("unverified");
    put(config, "{}");
    expect((await probe()).plugin.status).toBe("unregistered");
  });
  it.skipIf(process.platform === "win32")(
    "handles a symlinked home and wrapper commands",
    async () => {
      const entry = register();
      symlinkSync(home, join(home, "alias"));
      put(
        config,
        JSON.stringify({
          plugins: [{ ...entry, package: realpathSync(entry.package) }],
        }),
      );
      put("bin/javamark-agent-router", "#!/bin/sh\nexit 1");
      const result = await probe({ home: join(home, "alias") });
      expect(result.plugin.status).toBe("unverified");
      expect(result.router).toEqual({ status: "launcher" });
    },
  );
  it("rejects oversized and non-file configuration without exposing data", async () => {
    register();
    put(config, " ".repeat(2 * 1024 * 1024) + "{}");
    expect((await probe()).plugin.status).toBe("invalid");
    rmSync(join(home, config));
    mkdirSync(join(home, config));
    expect((await probe()).plugin.status).toBe("invalid");
  });
  it.skipIf(process.platform !== "win32")(
    "resolves npm global Windows launchers",
    async () => {
      put("bin/javamark-agent-router.cmd", "");
      put(
        "bin/node_modules/javamark-agent-router/package.json",
        JSON.stringify({ name: "javamark-agent-router", version: "0.20.0" }),
      );
      put("bin/node_modules/javamark-agent-router/dist/cli.js", "");
      expect((await probe()).router.status).toBe("found");
    },
  );
});
