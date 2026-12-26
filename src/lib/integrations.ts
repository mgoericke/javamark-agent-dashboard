import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";

type Status =
  | "found"
  | "launcher"
  | "unverified"
  | "missing"
  | "invalid"
  | "configured"
  | "unregistered"
  | "checkout"
  | "unsupported";
export type Detection = { status: Status; version?: string };
type Options = {
  home: string;
  path: string;
  sandboxDir?: string;
  routerDir?: string;
  mirror: boolean;
  node: string;
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && !!value && !Array.isArray(value);
}

// Never return file contents, paths or parse errors to the browser.
async function metadata(path: string) {
  try {
    const file = await stat(/*turbopackIgnore: true*/ path);
    if (!file.isFile() || file.size > 2 * 1024 * 1024) return false;
    const value: unknown = JSON.parse(
      await readFile(/*turbopackIgnore: true*/ path, "utf8"),
    );
    return object(value) ? value : false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : false;
  }
}

async function file(path: string) {
  try {
    return (await stat(/*turbopackIgnore: true*/ path)).isFile();
  } catch {
    return false;
  }
}

function version(value: unknown) {
  return typeof value === "string" &&
    /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[\w.-]{1,32})?$/.test(value)
    ? value
    : undefined;
}

// Only inspect executable metadata. Never run a command from a project's PATH.
async function executable(name: string, path: string) {
  for (const dir of path.split(delimiter).filter(isAbsolute)) {
    for (const ext of process.platform === "win32"
      ? [".exe", ".cmd", ".bat"]
      : [""]) {
      const candidate = join(dir, name + ext);
      try {
        await access(candidate, constants.X_OK);
        if (await file(candidate)) return await realpath(candidate);
      } catch {
        /* Continue with the next PATH entry. */
      }
    }
  }
}

async function tool(name: string, path: string): Promise<Detection> {
  const binary = await executable(name, path);
  if (!binary) return { status: "missing" };
  // Versioned install roots used by Homebrew and mise. Other layouts have no reliable version.
  const parts = binary.split(sep);
  const index = parts.findIndex(
    (part, i) =>
      ["Caskroom", "Cellar", "installs"].includes(part) &&
      parts[i + 1] === name,
  );
  return {
    status: "found",
    version: index < 0 ? undefined : version(parts[index + 2]),
  };
}

async function webApp(
  name: string,
  dir: string | undefined,
  options: Options,
): Promise<Detection> {
  const command = dir ? undefined : await executable(name, options.path);
  if (!dir && !command) return { status: "missing" };
  if (dir && !isAbsolute(dir)) return { status: "invalid" };
  const root =
    dir ||
    (process.platform === "win32" && command?.endsWith(".cmd")
      ? join(dirname(command), "node_modules", name)
      : dirname(dirname(command!)));
  const pkg = await metadata(join(root, "package.json"));
  if (!dir && (!pkg || pkg.name !== name)) return { status: "launcher" };
  const v = pkg && version(pkg.version);
  if (!pkg || pkg.name !== name || !v) return { status: "invalid" };
  const built = await file(join(root, "dist/cli.js"));
  if (
    !built &&
    !(
      dir &&
      name === "agent-sandbox-ui" &&
      (await file(join(root, "src/cli.ts")))
    )
  )
    return { status: "invalid", version: v };
  const [major, minor] = options.node.split(".").map(Number);
  const unsupported =
    name === "agent-sandbox-ui"
      ? major < 22 || (major === 22 && minor < 18)
      : major < 24;
  return {
    status: unsupported ? "unsupported" : dir ? "checkout" : "found",
    version: v,
  };
}

async function routerPlugin(home: string): Promise<Detection> {
  const target = join(home, ".local/share/javamark-agent-router/plugin");
  const pkg = await metadata(join(target, "package.json"));
  const config = await metadata(join(home, ".config/opencode/opencode.json"));
  const plugins = config && config.plugins !== undefined ? config.plugins : [];
  const v = (pkg && version(pkg.version)) || undefined;
  if (config === false || !Array.isArray(plugins))
    return { status: "invalid", version: v };
  // Resolve only the expected installation, never paths supplied by plugin entries.
  const canonical = await realpath(target).catch(() => target);
  const entries = plugins.filter((entry) => {
    const path = object(entry) ? entry.package : entry;
    return (
      typeof path === "string" &&
      isAbsolute(path) &&
      [target, canonical].includes(resolve(path))
    );
  });
  if (
    config === null &&
    (await file(join(home, ".config/opencode/opencode.jsonc")))
  )
    return { status: "unverified", version: v };
  if (pkg === null && !entries.length) return { status: "missing" };
  if (
    !pkg ||
    pkg.name !== "javamark-agent-router" ||
    !v ||
    !(await file(join(target, "index.js"))) ||
    entries.length > 1
  )
    return { status: "invalid", version: v };
  if (!entries.length) return { status: "unregistered", version: v };
  const settings = entries[0].options;
  if (
    !object(settings) ||
    !object(settings.models) ||
    (settings.mode !== "auto" && settings.mode !== "session")
  )
    return { status: "invalid", version: v };
  // The standalone editor looks up the literal target, even for equivalent paths.
  if (entries[0].package !== target)
    return { status: "unverified", version: v };
  return { status: "configured", version: v };
}

export async function integrations(
  options: Options = {
    home: homedir(),
    path: process.env.PATH ?? "",
    node: process.versions.node,
    sandboxDir: process.env.AGENT_DASHBOARD_SANDBOX_DIR,
    routerDir: process.env.AGENT_DASHBOARD_ROUTER_DIR,
    mirror: !!process.env.AGENT_DASHBOARD_SBX_MANIFEST,
  },
) {
  const [sbx, sandbox, opencode, plugin, router] = await Promise.all([
    tool("sbx", options.path),
    webApp("agent-sandbox-ui", options.sandboxDir, options),
    tool("opencode", options.path),
    routerPlugin(options.home),
    webApp("javamark-agent-router", options.routerDir, options),
  ]);
  return { sbx, sandbox, opencode, plugin, router, mirror: options.mirror };
}
export type Integrations = Awaited<ReturnType<typeof integrations>>;
