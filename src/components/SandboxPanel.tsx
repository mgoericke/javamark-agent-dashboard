"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { SandboxDomains, SandboxNetworkLog, SandboxSecrets } from "./SandboxAccess";
import { SandboxCreate } from "./SandboxCreate";
import { SandboxEnvFile } from "./SandboxEnvFile";
import { SandboxKits } from "./SandboxKits";
import { SandboxOverviewPage } from "./SandboxManager";
import type { EnvFileView } from "@/lib/sandbox-kits";
import { MARKETPLACE } from "./PluginWidget";
import "./sandboxes.css";

const views = ["Overview", "Create", "Environment file", "Kits", "Secrets", "Domains", "Network log"] as const;
type View = (typeof views)[number];

/** The Sandboxes area. Its styles are in sandboxes.css and apply only below .sandbox-area. */
export function SandboxPanel({ onSessions }: { onSessions: () => void }) {
  const [view, setView] = useState<View>("Overview");
  const [scope, setScope] = useState("global");
  const [envFile, setEnvFile] = useState<EnvFileView>();
  const area = useRef<HTMLElement>(null);
  function open(next: View, secretScope = "global") {
    setScope(secretScope);
    setEnvFile(undefined);
    setView(next);
  }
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
          <SandboxCreate
            onDone={() => open("Overview")}
            onSecrets={() => open("Secrets")}
            onKits={() => open("Kits")}
            onEnvFile={(file) => {
              open("Environment file");
              setEnvFile(file);
            }}
          />
        )}
        {view === "Environment file" && <SandboxEnvFile initial={envFile} />}
        {view === "Kits" && <SandboxKits />}
        {view === "Secrets" && <SandboxSecrets initialScope={scope} />}
        {view === "Domains" && <SandboxDomains />}
        {view === "Network log" && <SandboxNetworkLog />}
      </div>
    </main>
  );
}
