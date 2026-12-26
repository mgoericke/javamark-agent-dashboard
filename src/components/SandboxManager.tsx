"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Sandbox } from "@/lib/agent-sandbox/backend/types";
import type { FolderList, SandboxOperation, SandboxOverview } from "@/lib/sandbox-manager";

const agents = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode" };
const working = { create: "Creating…", start: "Starting…", stop: "Stopping…", remove: "Removing…" };
const failed = { create: "Could not create", start: "Could not start", stop: "Could not stop", remove: "Could not remove" };
const statuses = { running: "Running", stopped: "Stopped", starting: "Starting…", stopping: "Stopping…", error: "Error" };

async function api<T>(path = "", method = "GET", body?: unknown): Promise<T> {
  const response = await fetch("/api/sandbox-manager" + path, {
    method,
    cache: "no-store",
    headers: {
      "x-agent-dashboard": "sandboxes",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data;
}
const message = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

function FolderPicker({ start, onPick }: { start: string; onPick: (path: string) => void }) {
  const [dir, setDir] = useState(start);
  const [list, setList] = useState<FolderList>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    api<FolderList>("/folders?" + new URLSearchParams({ dir })).then(
      (data) => {
        if (!current) return;
        setList(data);
        setError("");
        if (data.path !== "~") onPick(data.path);
      },
      (e) => {
        if (current) setError(message(e));
      },
    );
    return () => {
      current = false;
    };
  }, [dir, onPick]);
  return (
    <div className="folder-picker">
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" onClick={() => setDir("~")}>
            Go to home folder
          </button>
        </p>
      )}
      {list && !error && (
        <>
          <code>{list.path}</code>
          <ul>
            {list.parent && (
              <li>
                <button type="button" onClick={() => setDir(list.parent!)}>
                  ↑ Parent folder
                </button>
              </li>
            )}
            {list.folders.map((name) => (
              <li key={name}>
                <button type="button" onClick={() => setDir(`${list.path}/${name}`)}>
                  {name}
                </button>
              </li>
            ))}
          </ul>
          {!list.folders.length && <p>No folders in here.</p>}
        </>
      )}
    </div>
  );
}

function CreateForm({ onCreated, onCancel }: { onCreated: () => void; onCancel: () => void }) {
  const [path, setPath] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSending(true);
    setError("");
    try {
      await api("", "POST", {
        name,
        projectPath: path,
        agent: data.get("agent"),
        startNow: data.get("startNow") === "on",
      });
      onCreated();
    } catch (e) {
      setError(message(e));
      setSending(false);
    }
  }
  return (
    <form className="sandbox-form" onSubmit={submit}>
      <div>
        <label htmlFor="sandbox-path">Project folder</label>
        <div className="sandbox-inline">
          <input
            id="sandbox-path"
            required
            autoFocus
            spellCheck={false}
            placeholder="~/projects/…"
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
          <button type="button" aria-expanded={browsing} onClick={() => setBrowsing(!browsing)}>
            {browsing ? "Close" : "Browse"}
          </button>
        </div>
        {browsing && <FolderPicker start={path || "~"} onPick={setPath} />}
        <small>The agent can read and change this folder. Other files on this computer are not shared.</small>
      </div>
      <div>
        <label htmlFor="sandbox-name">Name</label>
        <input
          id="sandbox-name"
          required
          minLength={2}
          maxLength={63}
          pattern="[a-z0-9][a-z0-9\-]*[a-z0-9]"
          title="Lowercase letters, digits and hyphens"
          spellCheck={false}
          placeholder="order-service"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <small>Lowercase letters, digits and hyphens.</small>
      </div>
      <div>
        <label htmlFor="sandbox-agent">Agent</label>
        <select id="sandbox-agent" name="agent">
          {Object.entries(agents).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <label className="sandbox-check">
        <input type="checkbox" name="startNow" defaultChecked /> Keep it running after creation
      </label>
      <small>
        The sandbox gets your global sbx secrets, and the filtered IntelliJ access if you registered it. The first
        sandbox for an agent can take a few minutes, because sbx downloads its image.
      </small>
      {error && <p role="alert">{error}</p>}
      <div className="sandbox-inline">
        <button className="primary" disabled={sending}>
          {sending ? "Checking…" : "Create sandbox"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Row({
  sandbox,
  operation,
  act,
}: {
  sandbox: Sandbox;
  operation?: SandboxOperation;
  act: (path: string, method: string) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const { name, status } = sandbox;
  const pending = operation && !operation.error;
  const busy = pending || sending || status === "starting" || status === "stopping";
  const stopped = status === "stopped" || status === "error";
  // The copied backend reports agents it doesn't know as Claude Code plus this detail.
  const other = /^Agent in sbx: (.+)$/.exec(sandbox.detail ?? "")?.[1];
  async function run(path: string, method = "POST") {
    setSending(true);
    await act(`/${encodeURIComponent(name)}${path}`, method);
    setSending(false);
    setConfirming(false);
  }
  return (
    <div className="sandbox-item">
      <div className="integration-row">
        <div>
          <strong>{name}</strong>
          <div className="integration-note">
            {other ?? agents[sandbox.agent]}
            {sandbox.projectPath && ` · ${sandbox.projectPath}`}
            {!other && sandbox.detail && ` · ${sandbox.detail}`}
          </div>
        </div>
        <span data-ok={!pending && status === "running"} data-off={!pending && status === "stopped"}>
          {pending ? working[operation.kind] : statuses[status]}
        </span>
        <div className="sandbox-actions">
          {stopped ? (
            <>
              <button disabled={busy} aria-label={`Start ${name}`} onClick={() => run("/start")}>
                Start
              </button>
              <button disabled={busy} aria-label={`Remove ${name}`} aria-expanded={confirming} onClick={() => setConfirming(!confirming)}>
                Remove
              </button>
            </>
          ) : (
            <button disabled={busy} aria-label={`Stop ${name}`} onClick={() => run("/stop")}>
              Stop
            </button>
          )}
        </div>
      </div>
      {confirming && stopped && !pending && (
        <div className="sandbox-confirm" role="group" aria-label={`Confirm removing ${name}`}>
          <p>
            Remove <strong>{name}</strong>? This cannot be undone. Your project folder stays. Everything that exists only
            in the sandbox is lost, including installed programs, agent sessions and secrets stored for this sandbox.
          </p>
          <div className="sandbox-inline">
            <button className="danger" disabled={busy} onClick={() => run("", "DELETE")}>
              Remove permanently
            </button>
            <button autoFocus onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Create, start, stop and remove local Docker Sandboxes. sbx is only called while this panel is open. */
export function SandboxManager() {
  const [data, setData] = useState<SandboxOverview>();
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await api<SandboxOverview>();
      if (request !== latest.current) return;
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

  const operations = data?.operations ?? [];
  const creatingNow = operations.filter(
    (o) => o.kind === "create" && !o.error && !data?.sandboxes.some((s) => s.name === o.name),
  );
  return (
    <div className="sandbox-manager">
      <div className="integration-heading">
        <h2>Your sandboxes</h2>
        <button disabled={!data?.available || creating} onClick={() => setCreating(true)}>
          New sandbox
        </button>
      </div>
      {creating && (
        <CreateForm
          onCancel={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void refresh();
          }}
        />
      )}
      {[error, actionError].filter(Boolean).map((text) => (
        <p role="alert" key={text}>
          {text}
        </p>
      ))}
      {operations.map(
        (o) =>
          o.error && (
            <div role="alert" className="sandbox-error" key={o.name}>
              <span>
                {failed[o.kind]} <strong>{o.name}</strong>: {o.error}
              </span>
              <button onClick={() => act(`/${encodeURIComponent(o.name)}/dismiss`, "POST")}>Dismiss</button>
            </div>
          ),
      )}
      {!data && !error && <p role="status">Asking sbx for your sandboxes…</p>}
      {data && !data.available && (
        <p role="alert">Docker Sandboxes unavailable: {data.note} The dashboard retries automatically.</p>
      )}
      {creatingNow.map((o) => (
        <div className="integration-row" key={o.name} role="status">
          <div>
            <strong>{o.name}</strong>
            <div className="integration-note">This can take a few minutes. You can leave this page.</div>
          </div>
          <span>{working.create}</span>
        </div>
      ))}
      {data?.sandboxes.map((sandbox) => (
        <Row key={sandbox.id} sandbox={sandbox} operation={operations.find((o) => o.name === sandbox.name)} act={act} />
      ))}
      {data?.available && !data.sandboxes.length && !creatingNow.length && !creating && (
        <p>No sandboxes yet. Create one to give an agent its own isolated workspace.</p>
      )}
    </div>
  );
}
