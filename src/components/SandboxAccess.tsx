"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { NetworkEvent } from "@/lib/agent-sandbox/backend/types";
import type { DomainRow, SecretRow } from "@/lib/sandbox-access";
import type { SandboxOverview } from "@/lib/sandbox-manager";
import { api, message } from "./sandbox-api";

/** Loads a list and reloads it after each change. */
function useList<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await api<T>(path);
      if (request !== latest.current) return;
      setData(next);
      setError("");
    } catch (e) {
      if (request === latest.current) setError(message(e));
    }
  }, [path]);
  useEffect(() => {
    const requests = latest;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the response
    void reload();
    return () => {
      requests.current++;
    };
  }, [reload]);
  /** True if the change worked. */
  async function change(url: string, method: string, body?: unknown) {
    setBusy(true);
    let failure = "";
    try {
      await api(url, method, body);
    } catch (e) {
      failure = message(e);
    }
    await reload();
    if (failure) setError(failure);
    setBusy(false);
    return !failure;
  }
  return { data, error, busy, reload, change };
}

/** Asks in place before it acts. */
function Confirm({
  label,
  name,
  question,
  confirm,
  danger,
  disabled,
  onConfirm,
}: {
  label: string;
  /** What it acts on, for screen readers. */
  name: string;
  question: ReactNode;
  confirm: string;
  danger?: boolean;
  disabled: boolean;
  onConfirm: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button disabled={disabled} aria-label={`${label} ${name}`} onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }
  return (
    <div className="sandbox-ask" role="group" aria-label={`${label} ${name}`}>
      <p>{question}</p>
      <div className="sandbox-inline">
        <button
          className={danger ? "danger" : "primary"}
          disabled={disabled}
          onClick={async () => {
            await onConfirm();
            setOpen(false);
          }}
        >
          {confirm}
        </button>
        <button autoFocus onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function SandboxSecrets() {
  const { data, error, busy, change } = useList<SecretRow[]>("/secrets");
  const [sandboxes, setSandboxes] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [scope, setScope] = useState("global");
  const [saved, setSaved] = useState("");
  useEffect(() => {
    let current = true;
    api<SandboxOverview>("/sandboxes").then(
      (o) => {
        if (current) setSandboxes(o.sandboxes.map((s) => s.name));
      },
      () => {}, // the secret list shows why sbx is unavailable
    );
    return () => {
      current = false;
    };
  }, []);
  const wanted = name.trim();
  const replaces = data?.some((s) => s.scope === scope && (s.name === wanted || s.name === wanted.toLowerCase()));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setSaved("");
    if (await change("/secrets", "POST", { name, scope, value: fields.get("value"), hosts: fields.get("hosts") })) {
      form.reset();
      setName("");
      setSaved(`${wanted} saved.`);
    }
  }
  return (
    <div className="sandbox-manager">
      <p>
        Agents only see a placeholder. The sbx proxy on this computer replaces it, and only for the hosts of that secret.
        The dashboard never shows or stores the value.
      </p>
      <div className="integration-heading">
        <h2>Stored secrets</h2>
      </div>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Asking sbx…</p>}
      {data && !data.length && <p>No secrets yet.</p>}
      {data?.map((s) => (
        <div className="integration-row" key={s.scope + "\n" + s.name}>
          <div>
            <strong>{s.name}</strong>
            <code>{s.hint}</code>
            <div className="integration-note">
              {s.scope === "global" ? "All sandboxes" : `Only ${s.scope}`}
              {s.hosts.length > 0 && ` · Sent to ${s.hosts.join(", ")}`}
              {s.internal && " · Managed by sbx for an MCP server"}
            </div>
          </div>
          {!s.internal && (
            <Confirm
              label="Delete"
              name={s.name}
              danger
              disabled={busy}
              confirm="Delete permanently"
              question={
                s.scope === "global"
                  ? `Delete ${s.name} for all sandboxes? You need the value to add it again.`
                  : `Delete ${s.name} for ${s.scope}? You need the value to add it again.`
              }
              onConfirm={() => change("/secrets?" + new URLSearchParams({ name: s.name, scope: s.scope }), "DELETE")}
            />
          )}
        </div>
      ))}
      <h2>Add or replace a secret</h2>
      <form className="sandbox-form" onSubmit={submit} autoComplete="off">
        <div>
          <label htmlFor="secret-scope">Applies to</label>
          <select id="secret-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="global">All sandboxes, including new ones</option>
            {sandboxes.map((s) => (
              <option key={s} value={s}>
                Only {s}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="secret-name">Name</label>
          <input
            id="secret-name"
            required
            spellCheck={false}
            placeholder="NEXUS_TOKEN"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <small>
            An environment variable such as NEXUS_TOKEN, or a service sbx knows, such as anthropic, openai or github.
          </small>
        </div>
        <div>
          <label htmlFor="secret-value">Value</label>
          <input id="secret-value" name="value" type="password" required minLength={8} autoComplete="new-password" />
        </div>
        <div>
          <label htmlFor="secret-hosts">Hosts</label>
          <input id="secret-hosts" name="hosts" spellCheck={false} placeholder="nexus.example.com, *.example.org" />
          <small>The proxy sends the value only to these hosts. Leave empty for a service sbx knows.</small>
        </div>
        <div className="sandbox-inline">
          <button className="primary" disabled={busy}>
            {replaces ? "Replace secret" : "Save secret"}
          </button>
          {saved && <span role="status">{saved}</span>}
        </div>
      </form>
    </div>
  );
}

export function SandboxDomains() {
  const { data, error, busy, change } = useList<DomainRow[]>("/domains");
  const own = data?.filter((d) => !d.builtin) ?? [];
  const defaults = data?.filter((d) => d.builtin) ?? [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    if (await change("/domains", "POST", { domain: fields.get("domain"), note: fields.get("note") })) form.reset();
  }
  return (
    <div className="sandbox-manager">
      <p>
        sbx blocks every domain that is not allowed. Domains you add here apply to <strong>all sandboxes</strong>.
      </p>
      <form className="sandbox-form" onSubmit={submit}>
        <div>
          <label htmlFor="domain-name">Domain</label>
          <input id="domain-name" name="domain" required spellCheck={false} placeholder="api.example.com or *.example.com" />
        </div>
        <div>
          <label htmlFor="domain-note">Note (optional)</label>
          <input id="domain-note" name="note" maxLength={200} />
          <small>sbx has no field for notes. The dashboard forgets them when it restarts.</small>
        </div>
        <div className="sandbox-inline">
          <button className="primary" disabled={busy}>
            Allow domain
          </button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Asking sbx…</p>}
      <div className="integration-heading">
        <h2>Your domains</h2>
      </div>
      {data && !own.length && <p>None yet. Only the sbx defaults apply.</p>}
      {own.map((d) => (
        <div className="integration-row" key={d.domain}>
          <div>
            <strong>{d.domain}</strong>
            {d.note && <div className="integration-note">{d.note}</div>}
          </div>
          <Confirm
            label="Remove"
            name={d.domain}
            danger
            disabled={busy}
            confirm="Remove"
            question={
              d.together.length
                ? `Block ${d.domain} for all sandboxes? sbx keeps it in one rule with ${d.together.join(", ")}, so these go too.`
                : `Block ${d.domain} for all sandboxes?`
            }
            onConfirm={() =>
              change(
                "/domains?" + new URLSearchParams([["domain", d.domain], ...d.together.map((x) => ["with", x])]),
                "DELETE",
              )
            }
          />
        </div>
      ))}
      {defaults.length > 0 && (
        <details>
          <summary>{defaults.length} domains allowed by sbx defaults</summary>
          <ul className="sandbox-defaults">
            {defaults.map((d) => (
              <li key={d.domain}>
                <code>{d.domain}</code> <span>{d.note}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const shown = 200;
const time = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const isAddress = (host: string) => /^\d+(\.\d+){3}(:|$)/.test(host) || host.startsWith("[");

export function SandboxNetworkLog() {
  const { data, error, busy, reload, change } = useList<NetworkEvent[]>("/network-log");
  const [blocked, setBlocked] = useState(true);
  const [sandbox, setSandbox] = useState("");
  const [allowed, setAllowed] = useState<string[]>([]);
  const names = [...new Set(data?.map((e) => e.sandboxName))].sort();
  const rows = (data ?? []).filter(
    (e) => (!blocked || e.action === "blocked") && (!sandbox || e.sandboxName === sandbox),
  );
  return (
    <div className="sandbox-manager">
      <p>Hosts the sandboxes tried to reach, newest first. Repeated requests to a host are counted in one row.</p>
      <div className="sandbox-filters">
        <select aria-label="Sandbox" value={sandbox} onChange={(e) => setSandbox(e.target.value)}>
          <option value="">All sandboxes</option>
          {names.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <label className="sandbox-check">
          <input type="checkbox" checked={blocked} onChange={(e) => setBlocked(e.target.checked)} /> Blocked only
        </label>
        <button disabled={busy} onClick={() => void reload()}>
          Refresh
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Asking sbx…</p>}
      {data && !rows.length && <p>{blocked ? "Nothing was blocked." : "No requests yet."}</p>}
      {rows.slice(0, shown).map((e, i) => (
        <div className="integration-row" key={`${e.sandboxId} ${e.host} ${e.method} ${e.action} ${e.reason} ${i}`}>
          <div>
            <strong>{e.host}</strong>
            <div className="integration-note">
              {e.sandboxName} · {time.format(new Date(e.time))}
              {e.path && ` · ${e.path}`}
              {e.reason && ` · ${e.reason}`}
            </div>
          </div>
          <span data-ok={e.action === "allowed"}>{e.action === "allowed" ? "Allowed" : "Blocked"}</span>
          <div className="sandbox-actions">
              {e.action === "blocked" &&
                !isAddress(e.host) &&
                (allowed.includes(e.host) ? (
                  <small role="status">Allowed now</small>
                ) : (
                  <Confirm
                    label="Allow"
                    name={e.host}
                    disabled={busy}
                    confirm="Allow"
                    question={`Allow ${e.host} for all sandboxes?`}
                    onConfirm={async () => {
                      if (await change("/domains", "POST", { domain: e.host, note: "Allowed from the network log" })) {
                        setAllowed((list) => [...list, e.host]);
                      }
                    }}
                  />
                ))}
          </div>
        </div>
      ))}
      {rows.length > shown && <p>Showing the newest {shown} of {rows.length} entries.</p>}
    </div>
  );
}
