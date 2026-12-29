"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SandboxDomains, SandboxNetworkLog, SandboxSecrets } from "./SandboxAccess";
import { SandboxEdit } from "./SandboxEdit";
import { SandboxKits } from "./SandboxKits";
import { SandboxOverviewPage } from "./SandboxManager";
import { SandboxNew, type Way } from "./SandboxNew";
import { emptyWizard, type Wizard } from "./SandboxWizard";
import { preload, remember, remembered } from "./sandbox-ui";
import { MARKETPLACE, PluginWidget } from "./PluginWidget";
import "./sandboxes.css";

const views = ["Overview", "Kits", "Secrets", "Domains", "Network log"] as const;
/** "New" and "Edit" have no entry in the navigation, buttons on the overview open them. */
type View = (typeof views)[number] | "New" | "Edit";

function KnownIssues() {
  return (
    <details className="sb-issues">
      <summary>Known issues</summary>
      <ul>
        <li>
          “Create it now” can&apos;t set ports, limits, environment variables or commands on this computer, or use changes
          to the text. These need the <code>sbxenv.yaml</code>.
        </li>
        <li>sbx doesn&apos;t report kit arguments and environment variables, so “Recreate” can&apos;t fill them in.</li>
        <li>The dashboard only copies terminal commands. It can&apos;t open a terminal or run them.</li>
        <li>Allowed domains apply to all sandboxes. sbx removes whole rules, so other domains of a rule go too.</li>
        <li>Notes on domains are gone after a restart of the dashboard, unsaved text after a reload of the page.</li>
        <li>Only Claude Code sessions from sandboxes are shown, not those of Codex, OpenCode or other agents.</li>
      </ul>
    </details>
  );
}

/** The Sandboxes area. Its styles are in sandboxes.css and apply only below .sandbox-area. */
export function SandboxPanel({ onSessions }: { onSessions: () => void }) {
  const [view, setView] = useState<View>("Overview");
  const [scope, setScope] = useState("global");
  const [editing, setEditing] = useState("");
  const [dir, setDir] = useState<string>();
  const area = useRef<HTMLElement>(null);
  function open(next: View, secretScope = "global") {
    setScope(secretScope);
    setDir(undefined);
    setView(next);
  }
  useEffect(() => preload(["/secrets", "/domains", "/kit-settings"]), []);
  useLayoutEffect(() => {
    if (area.current) area.current.scrollTop = 0;
  }, [view]);
  return (
    <main ref={area} className="sandbox-area min-h-0 flex-1 overflow-auto">
      <header className="sb-bar">
        <div className="sb-brand">
          <strong>Sandbox manager</strong>
          <a href={MARKETPLACE} target="_blank" rel="noopener noreferrer">
            IntelliJ Plugin ↗
          </a>
        </div>
        <nav aria-label="Sandbox views">
          {views.map((name) => (
            <button key={name} aria-current={view === name ? "page" : (view === "New" || view === "Edit") && name === "Overview" ? "true" : undefined} onClick={() => open(name)}>
              {name}
            </button>
          ))}
        </nav>
      </header>
      <div className="sb-page">
        {view === "Overview" && (
          <SandboxOverviewPage
            onSessions={onSessions}
            onCreate={() => open("New")}
            onAddSecret={(name) => open("Secrets", name)}
            onEdit={(name) => {
              setEditing(name);
              open("Edit");
            }}
            onNetworkLog={() => open("Network log")}
          />
        )}
        {view === "New" && (
          <SandboxNew initialDir={dir} onDone={() => open("Overview")} onSecrets={() => open("Secrets")} onKits={() => open("Kits")} />
        )}
        {view === "Edit" && (
          <SandboxEdit
            name={editing}
            onDone={() => open("Overview")}
            onEnvFile={(folder) => {
              remember("way", "file" satisfies Way);
              open("New");
              setDir(folder);
            }}
          />
        )}
        {view === "Kits" && (
          <SandboxKits
            onUse={(id) => {
              const wizard = remembered<Wizard>("wizard") ?? emptyWizard;
              remember("wizard", { ...wizard, step: Math.min(wizard.step, 2), chosen: { [id]: {}, ...wizard.chosen } });
              remember("way", "guided" satisfies Way);
              open("New");
            }}
          />
        )}
        {view === "Secrets" && <SandboxSecrets initialScope={scope} />}
        {view === "Domains" && <SandboxDomains />}
        {view === "Network log" && <SandboxNetworkLog />}
        {/* Stays mounted, so JetBrains' button does not load again on every visit. */}
        <PluginWidget hidden={view !== "Overview"} />
        {view === "Overview" && <KnownIssues />}
      </div>
    </main>
  );
}
