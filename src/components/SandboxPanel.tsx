"use client";

import { useState, type ReactNode } from "react";
import { SandboxDomains, SandboxNetworkLog, SandboxSecrets } from "./SandboxAccess";
import { SandboxManager } from "./SandboxManager";

const views = ["Sandboxes", "Secrets", "Domains", "Network log"] as const;

/** `children` belong to the first view. */
export function SandboxPanel({ children }: { children: ReactNode }) {
  const [view, setView] = useState<(typeof views)[number]>("Sandboxes");
  return (
    <>
      <div className="sandbox-tabs" role="group" aria-label="Sandbox views">
        {views.map((name) => (
          <button key={name} aria-pressed={view === name} onClick={() => setView(name)}>
            {name}
          </button>
        ))}
      </div>
      {view === "Sandboxes" && (
        <>
          <SandboxManager />
          {children}
        </>
      )}
      {view === "Secrets" && <SandboxSecrets />}
      {view === "Domains" && <SandboxDomains />}
      {view === "Network log" && <SandboxNetworkLog />}
    </>
  );
}
