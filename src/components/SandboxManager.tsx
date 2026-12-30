"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { NetworkEvent, Sandbox } from "@/lib/agent-sandbox/backend/types";
import { ALL_PROJECTS, sessionHref } from "@/lib/projects";
import { sandboxGuide } from "@/lib/sandbox-guide";
import type { SandboxOperation, SandboxOverview } from "@/lib/sandbox-manager";
import { IntegrationStatus } from "./Integrations";
import { SessionDiscovery, useSandboxSessions } from "./SandboxSessions";
import { api, message } from "./sandbox-api";
import { AskRow, Command, PageHead, Pill, remember, remembered } from "./sandbox-ui";

const agents = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode" };
const working = { create: "Creating…", start: "Starting…", stop: "Stopping…", remove: "Removing…", recreate: "Recreating…" };
const failed = { create: "Could not create", start: "Could not start", stop: "Could not stop", remove: "Could not remove", recreate: "Could not recreate" };
const statuses = { running: "Running", stopped: "Stopped", starting: "Starting…", stopping: "Stopping…", error: "Error" };
const tones = { running: "ok", stopped: undefined, starting: "warn", stopping: "warn", error: "bad" } as const;
const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
const columns = 5;

function Guide({ sandbox, onAddSecret }: { sandbox: Sandbox; onAddSecret: () => void }) {
  return (
    <tr className="sb-more">
      <td colSpan={columns}>
        <ol className="sb-steps" aria-label={`How to work with ${sandbox.name}`}>
          {sandboxGuide(sandbox.name, sandbox.projectPath).map((step) => (
            <li key={step.title}>
              <div>
                <strong>{step.title}</strong>
                <p>{step.text}</p>
              </div>
              <Command label={step.title} command={step.command} />
            </li>
          ))}
        </ol>
        <p className="sb-foot">
          Run these in your own terminal.{" "}
          <button className="link" onClick={onAddSecret}>
            Add a secret for this sandbox only
          </button>
        </p>
      </td>
    </tr>
  );
}

function Row({
  sandbox,
  operation,
  sessions,
  open,
  setOpen,
  act,
  onSessions,
  onAddSecret,
  onEdit,
}: {
  sandbox: Sandbox;
  operation?: SandboxOperation;
  /** Recorded Claude Code sessions, if the dashboard follows this sandbox. */
  sessions?: number;
  open?: "guide" | "remove";
  setOpen: (open?: "guide" | "remove") => void;
  act: (path: string, method: string) => Promise<void>;
  onSessions: () => void;
  onAddSecret: () => void;
  onEdit: () => void;
}) {
  const [sending, setSending] = useState(false);
  const { name, status } = sandbox;
  const pending = operation && !operation.error;
  const busy = pending || sending || status === "starting" || status === "stopping";
  const stopped = status === "stopped" || status === "error";
  // The copied backend reports agents it doesn't know as Claude Code plus this detail.
  const other = /^Agent in sbx: (.+)$/.exec(sandbox.detail ?? "")?.[1];
  async function run(path: string, method = "POST") {
    setSending(true);
    await act(`/sandboxes/${encodeURIComponent(name)}${path}`, method);
    setSending(false);
  }
  return (
    <>
      <tr data-open={!!open}>
        <th scope="row">
          {name}
          <small className="mono">{sandbox.projectPath.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~")}</small>
          {!other && sandbox.detail && <small>{sandbox.detail}</small>}
        </th>
        <td data-label="Agent">
          <span className="sb-tag">{other ?? agents[sandbox.agent]}</span>
        </td>
        <td data-label="Status">
          <Pill tone={pending ? "warn" : tones[status]}>{!pending ? statuses[status] : operation.test ? "Testing settings…" : working[operation.kind]}</Pill>
        </td>
        <td data-label="Created" className="sb-muted">
          {sandbox.createdAt ? date.format(new Date(sandbox.createdAt)) : "–"}
        </td>
        <td className="sb-actions">
          {!!sessions && (
            <Link
              prefetch={false}
              onNavigate={onSessions}
              aria-label={`${sessions} recorded sessions of ${name}`}
              href={sessionHref(undefined, ALL_PROJECTS, "sbx:" + name)}
            >
              {sessions} {sessions === 1 ? "session" : "sessions"}
            </Link>
          )}
          <button
            aria-label={`How to work with ${name}`}
            aria-expanded={open === "guide"}
            onClick={() => setOpen(open === "guide" ? undefined : "guide")}
          >
            How to work with it
          </button>
          <button disabled={busy} aria-label={`Edit ${name}`} onClick={onEdit}>
            Edit
          </button>
          <button
            className="sb-toggle"
            disabled={busy}
            aria-label={`${stopped ? "Start" : "Stop"} ${name}`}
            onClick={() => run(stopped ? "/start" : "/stop")}
          >
            {stopped ? "Start" : "Stop"}
          </button>
          <button
            className="quiet"
            disabled={busy || !stopped}
            title={stopped ? undefined : "Stop it first"}
            aria-label={`Remove ${name}`}
            aria-expanded={open === "remove"}
            onClick={() => setOpen(open === "remove" ? undefined : "remove")}
          >
            Remove
          </button>
        </td>
      </tr>
      {open === "guide" && <Guide sandbox={sandbox} onAddSecret={onAddSecret} />}
      {open === "remove" && stopped && !pending && (
        <AskRow
          columns={columns}
          label={`Confirm removing ${name}`}
          confirm="Remove permanently"
          danger
          busy={busy}
          onConfirm={() => run("", "DELETE")}
          onClose={() => setOpen(undefined)}
        >
          Remove <strong>{name}</strong>? This cannot be undone. Your project folder stays. Everything that exists only in
          the sandbox is lost, including installed programs, agent sessions and secrets stored for this sandbox.
        </AskRow>
      )}
    </>
  );
}

/** Hosts sbx blocked within the last hour. The log has one entry per host with the time of its last request. */
function useBlockedHosts() {
  const [count, setCount] = useState(() => remembered<number>("blocked"));
  useEffect(() => {
    let current = true;
    async function load() {
      if (document.hidden) return;
      try {
        const log = await api<NetworkEvent[]>("/network-log");
        const since = Date.now() - 3_600_000;
        const hosts = log.filter((e) => e.action === "blocked" && Date.parse(e.time) > since).map((e) => e.host);
        remember("/network-log", log);
        remember("blocked", new Set(hosts).size);
        if (current) setCount(new Set(hosts).size);
      } catch {
        if (current) setCount(undefined); // the sandbox list shows why sbx is unavailable
      }
    }
    void load();
    const timer = setInterval(load, 60_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, []);
  return count;
}

/** Lists, starts, stops and removes local Docker Sandboxes. sbx is only called while this page is open. */
export function SandboxOverviewPage({
  onSessions,
  onCreate,
  onAddSecret,
  onEdit,
  onNetworkLog,
}: {
  onSessions: () => void;
  onCreate: () => void;
  onAddSecret: (sandbox: string) => void;
  onEdit: (sandbox: string) => void;
  onNetworkLog: () => void;
}) {
  const [data, setData] = useState(() => remembered<SandboxOverview>("/sandboxes"));
  const [error, setError] = useState("");
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await api<SandboxOverview>("/sandboxes");
      if (request !== latest.current) return;
      remember("/sandboxes", next);
      setData(next);
      setError("");
    } catch (e) {
      if (request === latest.current) setError(message(e));
    }
  }, []);

  const pending = data?.operations.some((o) => !o.error) ?? false;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    async function poll() {
      clearTimeout(timer);
      if (!document.hidden) await refresh();
      if (!stopped) timer = setTimeout(poll, pending ? 1500 : 5000);
    }
    const visible = () => {
      if (!document.hidden) void poll();
    };
    void poll();
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [pending, refresh]);

  const [actionError, setActionError] = useState("");
  const act = useCallback(
    async (path: string, method: string) => {
      setActionError("");
      try {
        await api(path, method);
      } catch (e) {
        setActionError(message(e));
      }
      await refresh();
    },
    [refresh],
  );

  const [open, setOpen] = useState<{ name: string; what: "guide" | "remove" }>();
  const sessions = useSandboxSessions();
  const blocked = useBlockedHosts();
  const operations = data?.operations ?? [];
  const sandboxes = data?.sandboxes ?? [];
  const creatingNow = operations.filter(
    (o) => (o.kind === "create" || o.kind === "recreate") && !o.error && !sandboxes.some((s) => s.name === o.name),
  );
  const ready = data?.available;
  // Quiet when nothing matches. Without a usable sbx, the note above already says why.
  const security = error ? undefined : data?.security;
  const affected = security?.status === "affected";
  return (
    <>
      <PageHead
        title="Sandboxes"
        action={
          <button className="primary" onClick={onCreate}>
            New sandbox
          </button>
        }
      >
        Manage agent workspaces and open their recorded sessions.
      </PageHead>
      <ul className="sb-stats">
        <li>
          <b>{ready ? sandboxes.length : "–"}</b> {sandboxes.length === 1 ? "sandbox" : "sandboxes"}
        </li>
        <li data-tone={sandboxes.some((s) => s.status === "running") ? "ok" : undefined}>
          <b>{ready ? sandboxes.filter((s) => s.status === "running").length : "–"}</b> running now
        </li>
        <li data-tone={blocked ? "bad" : undefined}>
          <b>{blocked ?? "–"}</b> {blocked === 1 ? "host" : "hosts"} blocked in the last hour
          <button className="link" onClick={onNetworkLog}>
            Network log
          </button>
        </li>
      </ul>
      {[error, actionError].filter(Boolean).map((text) => (
        <p role="alert" className="sb-note" data-tone="bad" key={text}>
          {text}
        </p>
      ))}
      {data && !data.available && (
        <p role="alert" className="sb-note" data-tone="bad">
          Docker Sandboxes unavailable: {data.note} The dashboard retries automatically.
        </p>
      )}
      {security && (affected || (security.status === "unknown" && ready)) && (
        <div className="sb-note" data-tone={affected ? "bad" : "warn"}>
          <div>
            {affected ? (
              <>
                <strong>sbx {security.version} has known vulnerabilities.</strong> Upgrade to {security.upgradeTo} or later.
              </>
            ) : (
              "Could not check this sbx version for known vulnerabilities."
            )}{" "}
            <a href="https://docs.docker.com/security/security-announcements/" target="_blank" rel="noopener noreferrer">
              Docker security announcements
            </a>
            {affected && (
              <details className="sb-cves">
                <summary>
                  Show {security.advisories.length} {security.advisories.length === 1 ? "CVE" : "CVEs"} (list reviewed {security.reviewed})
                </summary>
                <ul>
                  {security.advisories.map((a) => (
                    <li key={a.id}>
                      <a href={`https://www.cve.org/CVERecord?id=${encodeURIComponent(a.id)}`} target="_blank" rel="noopener noreferrer">
                        {a.id}
                      </a>
                      : {a.title}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      )}
      {operations.map(
        (o) =>
          o.error && (
            <div role="alert" className="sb-note" data-tone="bad" key={o.name}>
              <span>
                {failed[o.kind]} <strong>{o.name}</strong>: {o.error}
                {o.command && (
                  <>
                    {" "}Try it again in your terminal:
                    <Command label="Create the sandbox" command={o.command} />
                  </>
                )}
              </span>
              <button onClick={() => act(`/sandboxes/${encodeURIComponent(o.name)}/dismiss`, "POST")}>Dismiss</button>
            </div>
          ),
      )}
      {(ready || !data) && (
        <div className="sb-panel">
          {!data && <p className="sb-empty sb-waiting" role="status">{error ? "No data from sbx yet." : "Asking sbx for your sandboxes…"}</p>}
          {ready && !sandboxes.length && !creatingNow.length && (
            <p className="sb-empty">
              No sandboxes yet. A sandbox gives an agent its own isolated workspace.{" "}
              <button className="link" onClick={onCreate}>
                Create one
              </button>
            </p>
          )}
          {(sandboxes.length > 0 || creatingNow.length > 0) && (
            <table className="sb-overview">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Agent</th>
                  <th scope="col">Status</th>
                  <th scope="col">Created</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {creatingNow.map((o) => (
                  <tr key={o.name}>
                    <th scope="row">
                      {o.name}
                      <small>This can take a few minutes. You can leave this page.</small>
                    </th>
                    <td data-label="Agent" className="sb-muted">–</td>
                    <td data-label="Status">
                      <Pill tone="warn">{working[o.kind]}</Pill>
                    </td>
                    <td data-label="Created" className="sb-muted">–</td>
                    <td className="sb-actions" />
                  </tr>
                ))}
                {sandboxes.map((sandbox) => (
                  <Row
                    key={sandbox.id}
                    sandbox={sandbox}
                    operation={operations.find((o) => o.name === sandbox.name)}
                    sessions={sessions?.rows.find((r) => r.name === sandbox.name)?.count}
                    open={open?.name === sandbox.name ? open.what : undefined}
                    setOpen={(what) => setOpen(what && { name: sandbox.name, what })}
                    act={act}
                    onSessions={onSessions}
                    onAddSecret={() => onAddSecret(sandbox.name)}
                    onEdit={() => onEdit(sandbox.name)}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {(data || error) && (
        <>
          <SessionDiscovery snapshot={sessions} known={sandboxes.map((s) => s.name)} onSessions={onSessions} />
          <details className="sb-panel sb-details">
            <summary>Host setup and more tools</summary>
            <div className="platform-panel">
              <IntegrationStatus panel="Sandboxes" />
            </div>
            <p>
              GitHub and GitLab as a source and the IDE access settings are available in the standalone{" "}
              <a href="https://github.com/mgoericke/javamark-agent-sandbox" target="_blank" rel="noopener noreferrer">
                Agent Sandbox ↗
              </a>{" "}
              tool.
            </p>
          </details>
        </>
      )}
    </>
  );
}
