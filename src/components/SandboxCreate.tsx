"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { FolderList } from "@/lib/sandbox-manager";
import type { SecretRow } from "@/lib/sandbox-access";
import { api, message } from "./sandbox-api";
import { PageHead, useList } from "./sandbox-ui";

const agents = [
  ["claude-code", "Claude Code", "Anthropic, CLI agent"],
  ["codex", "Codex", "OpenAI, CLI agent"],
  ["opencode", "OpenCode", "Open source, many models"],
];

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
    <div className="sb-picker">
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

export function SandboxCreate({ onDone, onSecrets }: { onDone: () => void; onSecrets: () => void }) {
  const [path, setPath] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const { data: secrets } = useList<SecretRow[]>("/secrets");
  const global = secrets?.filter((s) => s.scope === "global" && !s.internal).map((s) => s.name) ?? [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSending(true);
    setError("");
    try {
      await api("/sandboxes", "POST", {
        name: data.get("name"),
        projectPath: path,
        agent: data.get("agent"),
        startNow: data.get("startNow") === "on",
      });
      onDone();
    } catch (e) {
      setError(message(e));
      setSending(false);
    }
  }
  return (
    <>
      <PageHead title="New sandbox">
        The agent only sees the project folder you choose. Network access goes through the proxy and is limited to the
        allowed domains.
      </PageHead>
      <form className="sb-panel sb-form" onSubmit={submit}>
        <div>
          <label htmlFor="sandbox-path">Project folder</label>
          <small id="sandbox-path-hint">The agent can read and change this folder. Other files on this computer are not shared.</small>
          <div className="sb-inline">
            <input
              id="sandbox-path"
              aria-describedby="sandbox-path-hint"
              required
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
        </div>
        <fieldset>
          <legend>Agent</legend>
          <div className="sb-agents">
            {agents.map(([id, label, note], i) => (
              <label key={id}>
                <input type="radio" name="agent" value={id} defaultChecked={i === 0} />
                <strong>{label}</strong>
                <small>{note}</small>
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <label htmlFor="sandbox-name">Name</label>
          <small id="sandbox-name-hint">Lowercase letters, digits and hyphens.</small>
          <input
            id="sandbox-name"
            name="name"
            aria-describedby="sandbox-name-hint"
            required
            minLength={2}
            maxLength={63}
            pattern="[a-z0-9][a-z0-9\-]*[a-z0-9]"
            title="Lowercase letters, digits and hyphens"
            spellCheck={false}
            placeholder="order-service"
          />
        </div>
        <div>
          <h2>Secrets</h2>
          <small>
            The sandbox gets all global secrets
            {global.length > 0 && (
              <>
                : <code>{global.join(", ")}</code>
              </>
            )}
            , and the filtered IntelliJ access if you registered it. You can add secrets for this sandbox only after you
            created it.{" "}
            <button type="button" className="link" onClick={onSecrets}>
              Manage secrets
            </button>
          </small>
        </div>
        <label className="sb-check">
          <input type="checkbox" name="startNow" defaultChecked /> Keep it running after creation
        </label>
        {error && <p role="alert">{error}</p>}
        <div>
          <div className="sb-inline">
            <button className="primary" disabled={sending}>
              {sending ? "Checking…" : "Create sandbox"}
            </button>
            <button type="button" onClick={onDone}>
              Cancel
            </button>
          </div>
          <small>The first sandbox for an agent can take a few minutes, because sbx downloads its image.</small>
        </div>
      </form>
    </>
  );
}
