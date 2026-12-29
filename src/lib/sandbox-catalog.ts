import type { KitRef, KitSetting } from "./agent-sandbox/backend/types.ts";
import { envExamples } from "./agent-sandbox/examples.ts";

export interface CatalogKit {
  id: string;
  label: string;
  adds: string;
  /** Arguments with a fixed set of values. The first one is the kit's default. */
  options?: { arg: string; label: string; values: string[] }[];
}

/**
 * The kits of javamark-agent-sandbox, as described in its kits/README.md. sbx loads them from
 * GitHub, so they also work without a checkout of that repository.
 */
export const catalog: CatalogKit[] = [
  {
    id: "java",
    label: "Java",
    adds: "JDK, Maven and, if wanted, Gradle",
    options: [
      { arg: "jdk", label: "JDK", values: ["21", "17", "25"] },
      { arg: "gradle", label: "Gradle", values: ["false", "true"] },
    ],
  },
  { id: "node", label: "Node.js", adds: "Node.js with npm, pnpm and Yarn", options: [{ arg: "version", label: "Version", values: ["24", "22", "26"] }] },
  { id: "python", label: "Python", adds: "Python with pip and uv", options: [{ arg: "version", label: "Version", values: ["3.14", "3.12", "3.13", "3.15"] }] },
  { id: "go", label: "Go", adds: "The latest Go" },
  { id: "rust", label: "Rust", adds: "The latest stable Rust with Cargo, Clippy, rustfmt and a C compiler" },
  { id: "honeytoken", label: "Honeytoken", adds: "Fake credentials for a blocked domain, a tripwire for data theft" },
  { id: "undo", label: "Undo", adds: "Automatic snapshots of the project, and a command to roll back" },
  { id: "quality-gate", label: "Quality gate", adds: "Looks for secrets before every commit" },
  { id: "house-rules", label: "House rules", adds: "General working rules for every agent" },
  {
    id: "agent-look",
    label: "Agent look",
    adds: "Start message, status line and colors, for Claude Code only",
    options: [{ arg: "theme", label: "Theme", values: ["dark", "light", "none"] }],
  },
  { id: "offline", label: "Offline", adds: "Downloads dependencies at creation, then blocks package registries and GitHub" },
];

const repository = "github.com/mgoericke/javamark-agent-sandbox";
export const CATALOG_SOURCE = "github.com/mgoericke/";
export const kitDocs = (id: string) => `https://${repository}/tree/main/kits/${id}`;

/** Chosen kits and the arguments that differ from the default. */
export type ChosenKits = Record<string, Record<string, string>>;

const source = (id: string) => `git+https://${repository}.git#ref=main&dir=kits/${id}`;

/** The kits for the API. Offline has to run after the kits that install tools. */
export function chosenKits(chosen: ChosenKits, others: string[]): (KitRef | string)[] {
  const of = (last: boolean) =>
    catalog.flatMap(({ id }) => (chosen[id] && (id === "offline") === last ? [{ source: source(id), args: chosen[id] }] : []));
  return [...of(false), ...others, ...of(true)];
}

/** What an example sets up, so the wizard can start from it. Only reads the format of the bundled examples. */
export function presetOf(id: string) {
  const content = envExamples.find((e) => e.id === id)?.content ?? "";
  const at = content.search(/^(?!schemaVersion|name|agent|workspace|kits)[A-Za-z]+:/m);
  /** Everything that only works through the file, such as ports. */
  const extra = at < 0 ? "" : content.slice(at);
  const kits: KitRef[] = [];
  for (const line of (at < 0 ? content : content.slice(0, at)).split("\n")) {
    const kit = /^  - (?:source: )?(\S+)$/.exec(line);
    const arg = /^      ([\w-]+): "?(.*?)"?$/.exec(line);
    if (kit) kits.push({ source: kit[1]!, args: {} });
    else if (arg) kits.at(-1)!.args[arg[1]!] = arg[2]!;
  }
  return { ...splitKits(kits), extra, fileOnly: [...extra.matchAll(/^([A-Za-z]+):/gm)].map((m) => m[1]!) };
}

/** Kits of the catalog as a selection, all others as lines. */
export function splitKits(kits: KitRef[]) {
  const chosen: ChosenKits = {};
  const others: string[] = [];
  for (const kit of kits) {
    const known = catalog.find((k) => source(k.id) === kit.source);
    if (known) chosen[known.id] = kit.args;
    else others.push([kit.source, ...Object.entries(kit.args).map(([k, v]) => `${k}=${v}`)].join(" "));
  }
  return { chosen, others };
}

/** False if sbx would refuse the kits of the catalog because of where they come from. */
export function catalogAllowed(settings: KitSetting[] | undefined): boolean {
  const sources = settings?.find((s) => s.key === "kit.allowedSources")?.value;
  return !Array.isArray(sources) || sources.some((s) => s === "*" || (typeof s === "string" && s !== "" && `${repository}.git`.startsWith(s)));
}
