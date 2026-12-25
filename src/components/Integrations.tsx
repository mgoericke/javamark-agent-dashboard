"use client";

import { useEffect, useState } from "react";
import type { Detection, Integrations } from "@/lib/integrations";

const statusNames = {
  configured: "Registered",
  found: "Detected",
  unverified: "Verify registration",
  launcher: "Command found",
  checkout: "Local checkout",
  missing: "Not detected",
  unregistered: "Not registered",
  invalid: "Check setup",
  unsupported: "Update Node.js",
};
const setup = "https://github.com/mgoericke/javamark-agent-";

function ComponentRow({
  name,
  item,
  note,
  guide,
}: {
  name: string;
  item: Detection;
  note: string;
  guide: string;
}) {
  const needsSetup = [
    "missing",
    "invalid",
    "unregistered",
    "unverified",
    "unsupported",
  ].includes(item.status);
  return (
    <div className="integration-row">
      <div>
        <strong>{name}</strong>
        {item.version && <code>v{item.version}</code>}
        <div className="integration-note">
          {note}{" "}
          {needsSetup && (
            <a href={guide} target="_blank" rel="noopener noreferrer">
              Setup guide ↗
            </a>
          )}
        </div>
      </div>
      <span data-ok={!needsSetup}>{statusNames[item.status]}</span>
    </div>
  );
}

function webNote(item: Detection, sandbox: boolean) {
  if (item.status === "launcher")
    return "A launcher is on PATH. Package details could not be verified.";
  if (item.status === "unsupported")
    return sandbox
      ? "Requires Node.js 22.18 or later."
      : "Requires Node.js 24 or later.";
  if (item.status === "invalid")
    return "Check the package name, version and CLI entry point.";
  if (item.status === "missing")
    return sandbox
      ? "Point AGENT_DASHBOARD_SANDBOX_DIR at the web-ui folder."
      : "Set AGENT_DASHBOARD_ROUTER_DIR to the built package or install its CLI.";
  return sandbox
    ? "Standalone manager for sandboxes, kits and networking."
    : "Standalone editor for models, project overrides and quotas.";
}

export function IntegrationStatus({
  panel,
}: {
  panel: "Settings" | "Sandboxes" | "Agent Router";
}) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Integrations | "error" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/integrations", { signal: controller.signal, cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw Error();
        return res.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult("error");
      });
    return () => controller.abort();
  }, [attempt]);
  const data = result !== "error" && result;
  const sandbox = setup + "sandbox#quick-start",
    router = setup + "router#schnellstart";
  return (
    <div className="integrations">
      <div className="integration-heading">
        <h2>{panel === "Settings" ? "Optional integrations" : "Host setup"}</h2>
        <button
          disabled={!result}
          onClick={() => {
            setResult(null);
            retry((n) => n + 1);
          }}
        >
          {result ? "Check again" : "Checking…"}
        </button>
      </div>
      <div aria-live="polite">
        {result === "error" && (
          <p>
            Could not check the host. Try again when the dashboard is available.
          </p>
        )}
        {data && (
          <>
            {panel !== "Agent Router" && (
              <>
                <ComponentRow
                  name="Docker Sandboxes"
                  item={data.sbx}
                  guide={sandbox}
                  note={
                    data.sbx.status === "missing"
                      ? "Install sbx and add it to PATH to follow sandbox sessions."
                      : data.mirror
                        ? "Sandbox session discovery is enabled."
                        : "sbx is on PATH. Sandbox session discovery is off."
                  }
                />
                <ComponentRow
                  name="Agent Sandbox Web UI"
                  item={data.sandbox}
                  guide={sandbox}
                  note={webNote(data.sandbox, true)}
                />
              </>
            )}
            {panel !== "Sandboxes" && (
              <>
                <ComponentRow
                  name="OpenCode"
                  item={data.opencode}
                  guide="https://opencode.ai/docs/"
                  note={
                    data.opencode.status === "missing"
                      ? "Install OpenCode and add it to PATH."
                      : "OpenCode is on PATH."
                  }
                />
                <ComponentRow
                  name="Agent Router plugin"
                  item={data.plugin}
                  guide={router}
                  note={
                    data.plugin.status === "configured"
                      ? "Registered in the global OpenCode configuration."
                      : data.plugin.status === "unverified"
                        ? "An alternate path or JSONC file was found. Verify registration in the standalone router."
                        : data.plugin.status === "invalid"
                          ? "Check the plugin files and global OpenCode configuration."
                          : "Use the router installer to register the plugin in OpenCode."
                  }
                />
                <ComponentRow
                  name="Agent Router configurator"
                  item={data.router}
                  guide={router}
                  note={webNote(data.router, false)}
                />
              </>
            )}
          </>
        )}
      </div>
      <p>
        Read-only checks on this host. Service availability and sign-in are not
        tested.
      </p>
    </div>
  );
}
