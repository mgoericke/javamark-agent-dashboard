"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SandboxDomains, SandboxNetworkLog, SandboxSecrets } from "./SandboxAccess";
import { SandboxEnvFile } from "./SandboxEnvFile";
import { SandboxKits } from "./SandboxKits";
import { SandboxOverviewPage } from "./SandboxManager";
import { emptyWizard, SandboxWizard, type Wizard } from "./SandboxWizard";
import { preload, remember, remembered } from "./sandbox-ui";
import { MARKETPLACE, PluginWidget } from "./PluginWidget";
import "./sandboxes.css";

const views = ["Overview", "Create", "Environment file", "Kits", "Secrets", "Domains", "Network log"] as const;
type View = (typeof views)[number];

function KnownIssues() {
  return (
    <details className="sb-issues">
      <summary>Known issues</summary>
      <ul>
        <li>
          “Create it now” can&apos;t set ports, limits, environment variables or commands on this computer, or use changes
          to the text. These need the <code>sbxenv.yaml</code>.
        </li>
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
  const [envDir, setEnvDir] = useState<string>();
  const area = useRef<HTMLElement>(null);
  function open(next: View, secretScope = "global") {
    setScope(secretScope);
    setEnvDir(undefined);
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
            <button key={name} aria-current={view === name ? "page" : undefined} onClick={() => open(name)}>
              {name}
            </button>
          ))}
        </nav>
      </header>
      <div className="sb-page">
        {view === "Overview" && (
          <SandboxOverviewPage
            onSessions={onSessions}
            onCreate={() => open("Create")}
            onAddSecret={(name) => open("Secrets", name)}
            onNetworkLog={() => open("Network log")}
          />
        )}
        {view === "Create" && (
          <SandboxWizard
            onDone={() => open("Overview")}
            onSecrets={() => open("Secrets")}
            onKits={() => open("Kits")}
            onEnvFile={(dir) => {
              open("Environment file");
              setEnvDir(dir);
            }}
          />
        )}
        {view === "Environment file" && <SandboxEnvFile initialDir={envDir} />}
        {view === "Kits" && (
          <SandboxKits
            onUse={(id) => {
              const wizard = remembered<Wizard>("wizard") ?? emptyWizard;
              remember("wizard", { ...wizard, step: Math.min(wizard.step, 2), chosen: { [id]: {}, ...wizard.chosen } });
              open("Create");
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
