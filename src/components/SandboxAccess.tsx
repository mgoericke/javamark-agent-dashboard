"use client";

import { Fragment, useEffect, useState, type FormEvent } from "react";
import type { NetworkEvent } from "@/lib/agent-sandbox/backend/types";
import type { DomainRow, SecretRow } from "@/lib/sandbox-access";
import type { SandboxOverview } from "@/lib/sandbox-manager";
import { api } from "./sandbox-api";
import { AskRow, PageHead, Pill, remembered, useList } from "./sandbox-ui";

function Problem({ children }: { children: string }) {
  return (
    children && (
      <p role="alert" className="sb-note" data-tone="bad">
        {children}
      </p>
    )
  );
}

export function SandboxSecrets({ initialScope }: { initialScope: string }) {
  const { data, error, busy, change } = useList<SecretRow[]>("/secrets");
  const [sandboxes, setSandboxes] = useState<string[]>(
    () =>
      remembered<SandboxOverview>("/sandboxes")?.sandboxes.map((s) => s.name) ??
      (initialScope === "global" ? [] : [initialScope]),
  );
  const [name, setName] = useState("");
  const [scope, setScope] = useState(initialScope);
  const [saved, setSaved] = useState("");
  const [asking, setAsking] = useState("");
  useEffect(() => {
    let current = true;
    api<SandboxOverview>("/sandboxes").then(
      (o) => {
        if (current && o.available) setSandboxes(o.sandboxes.map((s) => s.name));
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
    <>
      <PageHead title="Secrets">
        Agents only see a placeholder. The sbx proxy on this computer replaces it, and only for the hosts of that secret.
        The dashboard never shows or stores the value.
      </PageHead>
      <p className="sb-note">
        <span>
          <strong>Global or per sandbox?</strong> Every sandbox gets the global secrets, new ones included. A secret for
          one sandbox goes to that sandbox only, for example a project token that other agents shouldn&apos;t use.
        </span>
      </p>
      <Problem>{error}</Problem>
      <div className="sb-panel">
        {!data && !error && <p className="sb-empty" role="status">Asking sbx…</p>}
        {data && !data.length && <p className="sb-empty">No secrets yet. Add the first one below.</p>}
        {!!data?.length && (
          <table className="sb-secrets">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Applies to</th>
                <th scope="col">Value</th>
                <th scope="col">Only sent to hosts</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((s) => {
                const key = s.scope + "\n" + s.name;
                const everywhere = s.scope === "global";
                return (
                  <Fragment key={key}>
                    <tr data-open={asking === key}>
                      <th scope="row" className="mono">
                        {s.name}
                        {s.internal && <small>Managed by sbx for an MCP server</small>}
                      </th>
                      <td data-label="Applies to">
                        <Pill>{everywhere ? "All sandboxes" : s.scope}</Pill>
                      </td>
                      <td data-label="Value" className="mono sb-muted">{s.hint}</td>
                      <td data-label="Hosts" className="mono">{s.hosts.join(", ") || "–"}</td>
                      <td className="sb-actions">
                        {!s.internal && (
                          <button
                            className="quiet"
                            disabled={busy}
                            aria-label={`Delete ${s.name}`}
                            aria-expanded={asking === key}
                            onClick={() => setAsking(asking === key ? "" : key)}
                          >
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                    {asking === key && (
                      <AskRow
                        columns={5}
                        label={`Confirm deleting ${s.name}`}
                        confirm="Delete permanently"
                        danger
                        busy={busy}
                        onClose={() => setAsking("")}
                        onConfirm={() =>
                          change("/secrets?" + new URLSearchParams({ name: s.name, scope: s.scope }), "DELETE")
                        }
                      >
                        Delete <strong>{s.name}</strong> for {everywhere ? "all sandboxes" : s.scope}? You need the value to
                        add it again.
                      </AskRow>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {(data || error) && (
      <form className="sb-panel sb-form" onSubmit={submit} autoComplete="off">
        <h2>Add or replace a secret</h2>
        <div>
          <label htmlFor="secret-scope">Applies to</label>
          <select id="secret-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="global">All sandboxes (global)</option>
            {sandboxes.map((s) => (
              <option key={s} value={s}>
                Only {s}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="secret-name">Name</label>
          <small id="secret-name-hint">
            An environment variable such as NEXUS_TOKEN, or a service sbx knows, such as anthropic, openai or github.
          </small>
          <input
            id="secret-name"
            aria-describedby="secret-name-hint"
            required
            spellCheck={false}
            placeholder="NEXUS_TOKEN"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="secret-value">Value</label>
          <input id="secret-value" name="value" type="password" required minLength={8} autoComplete="new-password" />
        </div>
        <div>
          <label htmlFor="secret-hosts">Hosts</label>
          <small id="secret-hosts-hint">
            The proxy sends the value only to these hosts. Leave empty for a service sbx knows.
          </small>
          <input
            id="secret-hosts"
            name="hosts"
            aria-describedby="secret-hosts-hint"
            spellCheck={false}
            placeholder="nexus.example.com, *.example.org"
          />
        </div>
        <div className="sb-inline">
          <button className="primary" disabled={busy}>
            {replaces ? "Replace secret" : "Save secret"}
          </button>
          <span role="status">{saved}</span>
        </div>
      </form>
      )}
    </>
  );
}

export function SandboxDomains() {
  const { data, error, busy, change } = useList<DomainRow[]>("/domains");
  const [asking, setAsking] = useState("");
  const own = data?.filter((d) => !d.builtin) ?? [];
  const defaults = data?.filter((d) => d.builtin) ?? [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    if (await change("/domains", "POST", { domain: fields.get("domain"), note: fields.get("note") })) form.reset();
  }
  return (
    <>
      <PageHead title="Domains">
        sbx blocks every domain that is not allowed. Domains you add here apply to <strong>all sandboxes</strong>.
      </PageHead>
      <Problem>{error}</Problem>
      <div className="sb-panel">
        <form className="sb-toolbar" onSubmit={submit}>
          <div>
            <label htmlFor="domain-name">Domain</label>
            <input id="domain-name" name="domain" required spellCheck={false} placeholder="api.example.com or *.example.com" />
          </div>
          <div>
            <label htmlFor="domain-note">Note (optional)</label>
            <input id="domain-note" name="note" maxLength={200} placeholder="Kept until the dashboard restarts" />
          </div>
          <button className="primary" disabled={busy}>
            Allow domain
          </button>
        </form>
        {!data && !error && <p className="sb-empty" role="status">Asking sbx…</p>}
        {data && !own.length && <p className="sb-empty">No domains of your own yet. Only the sbx defaults apply.</p>}
        {own.length > 0 && (
          <table className="sb-domains">
            <thead>
              <tr>
                <th scope="col">Domain</th>
                <th scope="col">Note</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {own.map((d) => (
                <Fragment key={d.domain}>
                  <tr data-open={asking === d.domain}>
                    <th scope="row" className="mono">{d.domain}</th>
                    <td data-label="Note" className="sb-muted">{d.note || "–"}</td>
                    <td className="sb-actions">
                      <button
                        className="quiet"
                        disabled={busy}
                        aria-label={`Remove ${d.domain}`}
                        aria-expanded={asking === d.domain}
                        onClick={() => setAsking(asking === d.domain ? "" : d.domain)}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                  {asking === d.domain && (
                    <AskRow
                      columns={3}
                      label={`Confirm removing ${d.domain}`}
                      confirm={d.together.length ? `Remove all ${d.together.length + 1}` : "Remove"}
                      danger
                      busy={busy}
                      onClose={() => setAsking("")}
                      onConfirm={() =>
                        change(
                          "/domains?" + new URLSearchParams([["domain", d.domain], ...d.together.map((x) => ["with", x])]),
                          "DELETE",
                        )
                      }
                    >
                      Block <strong>{d.domain}</strong> for all sandboxes?
                      {d.together.length > 0 && (
                        <>
                          {" "}
                          sbx keeps it in one rule with <strong>{d.together.join(", ")}</strong>, so {d.together.length > 1 ? "these go" : "that goes"} too.
                        </>
                      )}
                    </AskRow>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {defaults.length > 0 && (
        <details className="sb-panel sb-details">
          <summary>{defaults.length} domains allowed by sbx defaults</summary>
          <ul className="sb-defaults">
            {defaults.map((d) => (
              <li key={d.domain}>
                <code>{d.domain}</code> {d.note}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

const shown = 200;
const time = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const isAddress = (host: string) => /^\d+(\.\d+){3}(:|$)/.test(host) || host.startsWith("[");

export function SandboxNetworkLog() {
  const { data, error, busy, reload, change } = useList<NetworkEvent[]>("/network-log");
  const [blocked, setBlocked] = useState(false);
  const [sandbox, setSandbox] = useState("");
  const [allowed, setAllowed] = useState<string[]>([]);
  const [asking, setAsking] = useState("");
  const names = [...new Set(data?.map((e) => e.sandboxName))].sort();
  const rows = (data ?? []).filter(
    (e) => (!blocked || e.action === "blocked") && (!sandbox || e.sandboxName === sandbox),
  );
  return (
    <>
      <PageHead title="Network log">
        What the agents tried to reach, newest first. Repeated requests to a host share one row. You can allow a blocked
        host from here.
      </PageHead>
      <Problem>{error}</Problem>
      <div className="sb-panel">
        <div className="sb-toolbar">
          <select aria-label="Sandbox" value={sandbox} onChange={(e) => setSandbox(e.target.value)}>
            <option value="">All sandboxes</option>
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <label className="sb-check">
            <input type="checkbox" checked={blocked} onChange={(e) => setBlocked(e.target.checked)} /> Blocked only
          </label>
          <span className="sb-muted" role="status">
            {data && (rows.length > shown ? `Newest ${shown} of ${rows.length} entries` : `${rows.length} ${rows.length === 1 ? "entry" : "entries"}`)}
          </span>
          <button disabled={busy} onClick={() => void reload()}>
            Refresh
          </button>
        </div>
        {!data && !error && <p className="sb-empty" role="status">Asking sbx…</p>}
        {data && !rows.length && <p className="sb-empty">{blocked ? "Nothing was blocked." : "No requests yet."}</p>}
        {rows.length > 0 && (
          <table className="sb-log">
            <thead>
              <tr>
                <th scope="col">Last request</th>
                <th scope="col">Sandbox</th>
                <th scope="col">Target</th>
                <th scope="col">Result</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((e, i) => {
                const key = `${e.sandboxId} ${e.host} ${e.method} ${e.action} ${e.reason} ${i}`;
                return (
                  <Fragment key={key}>
                    <tr data-open={asking === key}>
                      <td data-label="Last request" className="sb-muted sb-time">{time.format(new Date(e.time))}</td>
                      <td data-label="Sandbox">{e.sandboxName}</td>
                      <td data-label="Target" className="mono">
                        <span>
                          <span className="sb-muted">{e.method}</span> {e.host}
                          {e.path && <small>{e.path}</small>}
                        </span>
                      </td>
                      <td data-label="Result">
                        <span>
                          <Pill tone={e.action === "allowed" ? "ok" : "bad"}>
                            {e.action === "allowed" ? "Allowed" : "Blocked"}
                          </Pill>
                          {e.reason && <small>{e.reason}</small>}
                        </span>
                      </td>
                      <td className="sb-actions">
                        {e.action === "blocked" &&
                          !isAddress(e.host) &&
                          (allowed.includes(e.host) ? (
                            <span role="status" className="sb-muted">Allowed now</span>
                          ) : (
                            <button
                              disabled={busy}
                              aria-label={`Allow ${e.host}`}
                              aria-expanded={asking === key}
                              onClick={() => setAsking(asking === key ? "" : key)}
                            >
                              Allow
                            </button>
                          ))}
                      </td>
                    </tr>
                    {asking === key && (
                      <AskRow
                        columns={5}
                        label={`Confirm allowing ${e.host}`}
                        confirm="Allow for all sandboxes"
                        busy={busy}
                        onClose={() => setAsking("")}
                        onConfirm={async () => {
                          if (await change("/domains", "POST", { domain: e.host, note: "Allowed from the network log" })) {
                            setAllowed((list) => [...list, e.host]);
                          }
                        }}
                      >
                        Allow <strong>{e.host}</strong> for all sandboxes?
                      </AskRow>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
