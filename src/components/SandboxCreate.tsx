"use client";

import { useEffect, useRef, useState } from "react";
import type { FolderList } from "@/lib/sandbox-manager";
import type { SecretRow } from "@/lib/sandbox-access";
import { api, message } from "./sandbox-api";
import { KitCheck, kitLines } from "./SandboxKits";
import { PageHead, useList } from "./sandbox-ui";
import type { EnvFileView } from "@/lib/sandbox-kits";

const agents = [
  ["claude-code", "Claude Code", "Anthropic, CLI agent"],
  ["codex", "Codex", "OpenAI, CLI agent"],
  ["opencode", "OpenCode", "Open source, many models"],
];

export function FolderPicker({ start, onPick }: { start: string; onPick: (path: string) => void }) {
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

/** The folder's sbxenv.yaml, if it has one. A path that is still being typed has none. */
function useEnvFile(path: string) {
  const [found, setFound] = useState<{ path: string; file: EnvFileView }>();
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      if (!path.trim()) return;
      api<EnvFileView>("/env-file?" + new URLSearchParams({ dir: path })).then(
        (file) => {
          if (current) setFound({ path, file });
        },
        () => {},
      );
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path]);
  return found?.path === path && found.file.exists ? found.file : undefined;
}

export function SandboxCreate({
  onDone,
  onSecrets,
  onKits,
  onEnvFile,
}: {
  onDone: () => void;
  onSecrets: () => void;
  onKits: () => void;
  onEnvFile: (file: EnvFileView) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [kits, setKits] = useState("");
  const [agentKit, setAgentKit] = useState("");
  const [path, setPath] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const { data: secrets } = useList<SecretRow[]>("/secrets");
  const global = secrets?.filter((s) => s.scope === "global" && !s.internal).map((s) => s.name) ?? [];
  const envFile = useEnvFile(path);
  async function submit(asFile: boolean) {
    if (!form.current?.reportValidity()) return;
    const data = new FormData(form.current);
    setSending(true);
    setError("");
    try {
      const input = {
        name: data.get("name"),
        projectPath: path,
        agent: data.get("agent"),
        startNow: data.get("startNow") === "on",
        kits: kitLines(kits),
        agentKit,
      };
      if (asFile) return onEnvFile(await api<EnvFileView>("/env-draft", "POST", input));
      await api("/sandboxes", "POST", input);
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
      <form
        ref={form}
        className="sb-panel sb-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(false);
        }}
      >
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
          <div role="status">
            {envFile && (
              <p className="sb-hint">
                This folder has an <code>sbxenv.yaml</code> that describes its sandbox. The settings below don&apos;t use
                it.{" "}
                <button type="button" className="link" onClick={() => onEnvFile(envFile)}>
                  Use the file instead
                </button>
              </p>
            )}
          </div>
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
        <details className="sb-optional">
          <summary>
            Kits <span>optional</span>
          </summary>
          <div>
            <label htmlFor="sandbox-kits">Add-on kits</label>
            <small id="sandbox-kits-hint">
              They add tools and settings, and can&apos;t be changed after creation. One per line: a registry reference,
              git+https://… or a local path (~/…), then arguments as name=value. Don&apos;t put secrets in arguments.
            </small>
            <textarea
              id="sandbox-kits"
              aria-describedby="sandbox-kits-hint"
              rows={3}
              spellCheck={false}
              placeholder="docker.io/sbx/playwright:1.61.1"
              value={kits}
              onChange={(e) => setKits(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="sandbox-agent-kit">Agent kit</label>
            <small id="sandbox-agent-kit-hint">Replaces the agent chosen above, for example with your own version of it.</small>
            <input
              id="sandbox-agent-kit"
              aria-describedby="sandbox-agent-kit-hint"
              spellCheck={false}
              placeholder="docker.io/my-org/my-agent:1.0"
              value={agentKit}
              onChange={(e) => setAgentKit(e.target.value)}
            />
          </div>
          <KitCheck
            entries={[
              ...(agentKit.trim() ? [{ kit: agentKit.trim(), wanted: "sandbox" }] : []),
              ...kitLines(kits).map((kit) => ({ kit, wanted: "mixin" })),
            ]}
          />
          <small>
            sbx only accepts kits from allowed sources.{" "}
            <button type="button" className="link" onClick={onKits}>
              Kit settings
            </button>
          </small>
        </details>
        <label className="sb-check">
          <input type="checkbox" name="startNow" defaultChecked /> Keep it running after creation
        </label>
        {error && <p role="alert">{error}</p>}
        <div>
          <div className="sb-inline">
            <button className="primary" disabled={sending}>
              {sending ? "Checking…" : "Create sandbox"}
            </button>
            <button type="button" disabled={sending || !!envFile} onClick={() => void submit(true)}>
              Write sbxenv.yaml instead
            </button>
            <button type="button" className="plain" onClick={onDone}>
              Cancel
            </button>
          </div>
          <small>The first sandbox for an agent can take a few minutes, because sbx downloads its image. With an
            sbxenv.yaml in the project, everyone who works on it gets the same sandbox.
          </small>
        </div>
      </form>
    </>
  );
}
