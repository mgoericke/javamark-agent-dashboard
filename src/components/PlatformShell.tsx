"use client";

import {
  Activity,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { SandboxPanel } from "./SandboxPanel";
import { SandboxSessions } from "./SandboxSessions";
import { IntegrationStatus } from "./Integrations";
import { useRouter } from "next/navigation";

const repository = "https://github.com/mgoericke/javamark-agent-";
const questions = [
  [
    "Settings",
    "What does Detected mean?",
    "Settings checks local installation metadata. Detected means the command is on PATH. For web tools, the package and entry point are also checked. Command found means only the launcher was identified. Local checkout means a package directory was supplied at launch. Registered means the plugin has a global OpenCode entry. Check again repeats the checks without starting services.",
  ],
  [
    "Sessions",
    "How do I follow a session?",
    "Select a project and a session. Agent Flow shows the steps and tools. Use J and K to move between sessions.",
  ],
  [
    "Sessions",
    "Does Replay run the agent again?",
    "Replay steps through recorded events without executing commands or using provider quota.",
  ],
  [
    "Sessions",
    "Where is Agent Pulse?",
    "Open Agent Pulse from the session detail header to follow activity in a separate window.",
  ],
  [
    "Sandboxes",
    "How do I see sandbox sessions?",
    "Use Sandboxes to open a Claude Code session list or switch Environment in Sessions. Discovery requires --auto-sandboxes or --sandbox NAME at launch. Only follow trusted sandboxes. Unmasked copies are kept temporarily on the host until normal shutdown.",
  ],
  [
    "Sandboxes",
    "Where can I manage sandboxes?",
    "Open Sandboxes to create, start, stop and remove local Docker Sandboxes. This works in Chrome, Edge, Firefox and Safari on this computer under your own user account. Kits, environment files and IDE access are available in the standalone Agent Sandbox tool.",
  ],
  [
    "Sandboxes",
    "Can an agent see my secrets?",
    "No. The sandbox only sees a placeholder. The sbx proxy replaces it on this computer, and only for the hosts of that secret. The dashboard never shows or stores the value.",
  ],
  [
    "Sandboxes",
    "Why is a request blocked?",
    "sbx blocks every domain without an allow rule. Open Sandboxes, Network log to see blocked requests and allow a domain. Domains you allow there apply to all sandboxes.",
  ],
  [
    "Agent Router",
    "How do I change models for one project?",
    "In the standalone Agent Router, select the project under Scope. Override individual settings or choose Inherit to follow global changes.",
  ],
  [
    "Agent Router",
    "Do I need to type route:?",
    "Automatic mode routes prompts without a prefix. In per-session mode, start a prompt with route: to activate routing for that session.",
  ],
  [
    "Settings",
    "Where are preferences stored?",
    "Theme, navigation width and session list visibility are stored in this browser for this dashboard address.",
  ],
];

function Help() {
  const [query, search] = useState("");
  const matches = questions.filter((row) =>
    row.join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <input
        type="search"
        aria-label="Search help"
        placeholder="Search questions and answers…"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {!matches.length && <p>No matches. Try “replay” or “sandbox”.</p>}
      {matches.map(([group, title, answer], i) => (
        <div key={title}>
          {matches[i - 1]?.[0] !== group && <h2>{group}</h2>}
          <details>
            <summary>{title}</summary>
            <p>{answer}</p>
          </details>
        </div>
      ))}
    </>
  );
}

const defaults = { light: false, expanded: false, list: true };
const labels = {
  light: "Light mode",
  expanded: "Expand navigation",
  list: "Show session list",
};
const storageKey = "javamark.dashboard.preferences";
let memory: typeof defaults | undefined;
let cached = defaults;
function readPrefs() {
  if (memory) return memory;
  try {
    const { light, expanded, list } = JSON.parse(
      localStorage.getItem(storageKey) ?? "{}",
    );
    if (![light, expanded, list].every((v) => typeof v === "boolean"))
      return defaults;
    if (
      light !== cached.light ||
      expanded !== cached.expanded ||
      list !== cached.list
    ) {
      cached = { light, expanded, list };
    }
    return cached;
  } catch {
    return defaults;
  }
}
function toggle(key: keyof typeof defaults) {
  const current = readPrefs();
  const next = { ...current, [key]: !current[key] };
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    memory = undefined;
  } catch {
    memory = next;
  }
  window.dispatchEvent(new Event(storageKey));
}

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener(storageKey, update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener(storageKey, update);
  };
}
type Panel =
  "Sessions" | "Sandboxes" | "Agent Router" | "Help & FAQ" | "Settings";

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export function PlatformShell({
  children,
  version,
  build,
}: {
  children: ReactNode;
  version: string;
  build: string;
}) {
  const [panel, setPanel] = useState<Panel>("Sessions");
  const router = useRouter();
  function open(next: Panel) {
    if (next === "Sessions" && panel !== next) router.refresh();
    setPanel(next);
  }
  const prefs = useSyncExternalStore(subscribe, readPrefs, () => defaults);
  useLayoutEffect(() => {
    const data = document.documentElement.dataset;
    data.theme = prefs.light ? "light" : "dark";
    delete data.initialWide;
    delete data.initialHidden;
  }, [prefs]);
  useLayoutEffect(() => {
    if (panel !== "Sessions") document.getElementById("panel-title")?.focus();
  }, [panel]);
  function item(
    label: string,
    path: string,
    click: () => void,
    active?: boolean,
  ) {
    return (
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        onClick={click}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <path d={path} />
        </svg>
        {prefs.expanded && <span>{label}</span>}
      </button>
    );
  }
  return (
    <div className="flex h-dvh">
      <nav
        className="platform-nav"
        aria-label="Dashboard"
        data-wide={prefs.expanded}
      >
        {item(prefs.expanded ? "Collapse menu" : "Expand menu", icons[0], () =>
          toggle("expanded"),
        )}
        <hr />
        {item(
          "Sessions",
          icons[1],
          () => open("Sessions"),
          panel === "Sessions",
        )}
        <hr />
        {item(
          "Sandboxes",
          icons[3],
          () => open("Sandboxes"),
          panel === "Sandboxes",
        )}
        {item(
          "Agent Router",
          icons[4],
          () => open("Agent Router"),
          panel === "Agent Router",
        )}
        <div className="flex-1" />
        {item(
          prefs.list ? "Hide session list" : "Show session list",
          icons[5],
          () => {
            toggle("list");
            open("Sessions");
          },
        )}
        {item(
          "Help & FAQ",
          "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 4.5 2.6Q12 12.5 12 14M12 17v.1",
          () => open("Help & FAQ"),
          panel === "Help & FAQ",
        )}
        {item(
          prefs.light ? "Dark mode" : "Light mode",
          prefs.light ? moon : sun,
          () => toggle("light"),
        )}
        {item(
          "Settings",
          icons[6],
          () => open("Settings"),
          panel === "Settings",
        )}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <Activity mode={panel === "Sessions" ? "visible" : "hidden"}>
          <div className="min-h-0 flex-1" data-session-list={prefs.list}>
            {children}
          </div>
        </Activity>
        {panel !== "Sessions" && (
          <main
            key={panel}
            className="platform-panel min-h-0 flex-1 overflow-auto"
          >
            <section>
              <h1 id="panel-title" tabIndex={-1}>
                {panel}
              </h1>
              {panel === "Help & FAQ" && <Help />}
              {panel === "Settings" && (
                <>
                  <h2>Appearance</h2>
                  {(Object.keys(labels) as Array<keyof typeof defaults>).map(
                    (key) => (
                      <label key={key}>
                        {labels[key]}
                        <input
                          type="checkbox"
                          checked={prefs[key]}
                          onChange={() => toggle(key)}
                        />
                      </label>
                    ),
                  )}
                  <p>Changes apply to this browser only.</p>
                </>
              )}
              {panel === "Sandboxes" && (
                <SandboxPanel>
                  <SandboxSessions onSessions={() => setPanel("Sessions")} />
                  <IntegrationStatus panel={panel} />
                  <h2>More sandbox tools</h2>
                  <p>
                    Kits, environment files and IDE access are available in the
                    standalone tool.
                  </p>
                  <External href={repository + "sandbox"}>
                    Agent Sandbox ↗
                  </External>
                  <External href="https://plugins.jetbrains.com/plugin/37593-agent-sandbox">
                    IntelliJ Plugin ↗
                  </External>
                </SandboxPanel>
              )}
              {panel !== "Help & FAQ" && panel !== "Sandboxes" && (
                <IntegrationStatus panel={panel} />
              )}
              {panel === "Agent Router" && (
                <>
                  <h2>OpenCode configuration</h2>
                  <p>
                    Use the standalone Agent Router to assign models, manage
                    project overrides and inspect provider quotas. Dashboard
                    integration is planned.
                  </p>
                </>
              )}
            </section>
          </main>
        )}
        <footer className="platform-footer">
          <External href={repository + "dashboard"}>
            GitHub · javamark-agent-dashboard
          </External>
          <span title={build}>
            <a
              aria-label={build}
              target="_blank"
              rel="noopener noreferrer"
              href={repository + "dashboard/tree/v" + version}
            >
              v{version}
            </a>
          </span>
          <External href="https://www.javamark.de/">javamark.de ↗</External>
          <External href="https://www.linkedin.com/in/mark-goericke/">
            LinkedIn ↗
          </External>
        </footer>
      </div>
    </div>
  );
}

const icons = [
  "M4 6h16M4 12h16M4 18h16",
  "M4 4h16v16H4z M8 9h8 M8 13h8 M8 17h4",
  "M2 12h5l3-9 4 18 3-9h5",
  "M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5",
  "M4 5h16M4 12h16M4 19h16 M8 3v4M16 10v4M10 17v4",
  "M3 4h18v16H3z M9 4v16 M16 9l-3 3 3 3",
  "M9 3h6l.6 2 2 1 2-.4 3 5-1.6 1.6v2l1 1-3 5-2-.5-2 1-.6 2h-5l-.6-2-2-1-2 .5-3-5 1-1v-2L1 10.6l3-5 2 .4 2-1z M15.5 12.5a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0",
];
const moon = "M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z";
const sun =
  "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5";
