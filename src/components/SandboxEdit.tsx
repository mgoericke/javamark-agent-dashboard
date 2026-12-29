"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { catalog, chosenKits, splitKits, type ChosenKits } from "@/lib/sandbox-catalog";
import type { SandboxDetails, SandboxFolder, SandboxOwn, SandboxPort } from "@/lib/sandbox-edit";
import { FolderField } from "./FolderField";
import { KitPicker } from "./KitPicker";
import { KitCheck, kitLines } from "./SandboxKits";
import { agents } from "./SandboxWizard";
import { api, message } from "./sandbox-api";
import { PageHead, useList } from "./sandbox-ui";

type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;
interface PartProps {
  box: SandboxDetails;
  busy: boolean;
  change: Change;
}

const home = (path: string) => path.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~");
const agentLabel = (id: string) => agents.find(([a]) => a === id)?.[1] ?? id;

function Ports({ box, busy, change }: PartProps) {
  const [port, setPort] = useState("");
  const [host, setHost] = useState("");
  const spec = (p: SandboxPort) => `${p.host ? `${p.host}:` : ""}${p.port}/${p.protocol}`;
  async function add(e: FormEvent) {
    e.preventDefault();
    if (await change("/ports", "POST", { port, host })) {
      setPort("");
      setHost("");
    }
  }
  return (
    <section className="sb-panel" aria-labelledby="edit-ports">
      <div className="sb-head">
        <h2 id="edit-ports">Ports</h2>
        <p>
          Reach a server in the sandbox from this computer. Other computers can&apos;t.
          {!box.running && " Adding a port starts the sandbox. It may stop again shortly after."}
        </p>
      </div>
      {box.ports.length > 0 && (
        <table className="sb-edit">
          <thead>
            <tr>
              <th scope="col">In the sandbox</th>
              <th scope="col">On this computer</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {box.ports.map((p) => (
              <tr key={spec(p)}>
                <th scope="row" className="mono">
                  {p.port}
                  {!p.protocol.startsWith("tcp") && ` (${p.protocol})`}
                </th>
                <td data-label="On this computer" className="mono">
                  {!p.host ? (
                    <span className="sb-muted">chosen at the next start</span>
                  ) : box.running && p.protocol.startsWith("tcp") ? (
                    <a href={`http://127.0.0.1:${p.host}`} target="_blank" rel="noopener noreferrer">
                      127.0.0.1:{p.host} ↗
                    </a>
                  ) : (
                    `127.0.0.1:${p.host}`
                  )}
                </td>
                <td className="sb-actions">
                  <button
                    className="quiet"
                    disabled={busy}
                    aria-label={`Remove port ${p.port}`}
                    onClick={() => change("/ports?" + new URLSearchParams({ spec: spec(p) }), "DELETE")}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form className="sb-toolbar sb-add" onSubmit={add}>
        <div>
          <label htmlFor="port-inside">Port in the sandbox</label>
          <input id="port-inside" type="number" min={1} max={65535} required placeholder="3000" value={port} onChange={(e) => setPort(e.target.value)} />
        </div>
        <div>
          <label htmlFor="port-host">Port on this computer</label>
          <input id="port-host" type="number" min={1} max={65535} placeholder="Automatic" value={host} onChange={(e) => setHost(e.target.value)} />
        </div>
        <button disabled={busy}>Add port</button>
      </form>
    </section>
  );
}

function Folders({ box, busy, change, onStart }: PartProps & { onStart: () => void }) {
  const [path, setPath] = useState("");
  const [write, setWrite] = useState(false);
  const row = (f: Pick<SandboxFolder, "path" | "target" | "readOnly">, note: string, action?: ReactNode) => (
    <tr key={f.target}>
      <th scope="row" className="mono">
        {home(f.path)}
        <small>
          {note}
          {f.target !== f.path && (
            <>
              {note && ", "}in the sandbox at <code>{f.target}</code>
            </>
          )}
        </small>
      </th>
      <td data-label="Access">{f.readOnly ? "Read only" : "Read and write"}</td>
      <td className="sb-actions">{action}</td>
    </tr>
  );
  async function add(e: FormEvent) {
    e.preventDefault();
    if (await change("/folders", "POST", { path, write })) setPath("");
  }
  return (
    <section className="sb-panel" aria-labelledby="edit-folders">
      <div className="sb-head">
        <h2 id="edit-folders">Folders</h2>
        <p>More folders from this computer. The sandbox only starts while all of them exist.</p>
      </div>
      <table className="sb-edit">
        <thead>
          <tr>
            <th scope="col">Folder</th>
            <th scope="col">Access</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {box.projectPath &&
            row(
              { path: box.projectPath, target: box.projectPath, readOnly: box.clone },
              box.clone ? "Project, the agent works on a copy in the sandbox" : "Project",
            )}
          {box.folders.map((f) =>
            row(
              f,
              f.added ? "" : "Set when the sandbox was created",
              f.added && (
                <button
                  className="quiet"
                  disabled={busy}
                  aria-label={`Remove folder ${home(f.path)}`}
                  onClick={() => change("/folders?" + new URLSearchParams({ target: f.target }), "DELETE")}
                >
                  Remove
                </button>
              ),
            ),
          )}
        </tbody>
      </table>
      {box.running ? (
        <form className="sb-form sb-add" onSubmit={add}>
          <FolderField id="folder-path" label="Another folder" hint="The path in the sandbox is the same." required value={path} onChange={setPath}>
            <button disabled={busy}>Add folder</button>
          </FolderField>
          <label className="sb-check">
            <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} /> The agent may change files in it
          </label>
        </form>
      ) : (
        <div className="sb-toolbar sb-add">
          <p>sbx can only add folders while the sandbox runs.</p>
          <button disabled={busy || !box.stopped} onClick={onStart}>
            {box.stopped ? "Start sandbox" : "Starting…"}
          </button>
        </div>
      )}
    </section>
  );
}

interface Settings {
  agent: string;
  agentKit: string;
  chosen: ChosenKits;
  others: string;
  cpus: string;
  memory: string;
}
function settingsOf(box: SandboxDetails): Settings {
  const { chosen, others } = splitKits(box.kits.map((source) => ({ source, args: {} })));
  return {
    agent: box.agent, agentKit: box.agentKit, chosen, others: others.join("\n"), cpus: box.cpus ? String(box.cpus) : "", memory: box.memory ?? "",
  };
}

const keepsHistory = (text: string) => /(^|\/)claude-sessions(?=$|[\s:@])/m.test(text);

/** What stays and what is gone, for this very sandbox. */
function Consequences({ box, own, settings }: { box: SandboxDetails; own?: SandboxOwn; settings: Settings }) {
  const history = settings.agent === "claude-code" && keepsHistory(box.kits.join("\n")) && keepsHistory(settings.others);
  const otherMcp = box.mcp.filter((name) => name !== "idea-safe");
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  return (
    <div className="sb-ways">
      <section aria-labelledby="recreate-kept">
        <h3 id="recreate-kept">Stays</h3>
        <ul>
          <li>
            The project folder <code>{home(box.projectPath)}</code>
          </li>
          {(box.ports.length > 0 || box.folders.length > 0) && (
            <li>
              {[box.ports.length && count(box.ports.length, "port"), box.folders.length && count(box.folders.length, "more folder")]
                .filter(Boolean)
                .join(" and ")}
            </li>
          )}
          <li>Global secrets and network rules</li>
          {history && <li>Claude&apos;s session history, kept by the kit claude-sessions</li>}
        </ul>
      </section>
      <section aria-labelledby="recreate-lost" data-tone="bad">
        <h3 id="recreate-lost">Is deleted</h3>
        <ul>
          {box.clone && (
            <li>
              <strong>The agent&apos;s copy of the repository.</strong> Push or copy that work first.
            </li>
          )}
          <li>Programs and files that exist only in the sandbox</li>
          {!history && <li>The agent&apos;s session history</li>}
          {!own && <li className="sb-waiting">Asking sbx for secrets and network rules of this sandbox…</li>}
          {!!own?.secrets.length && (
            <li>
              Secrets for only this sandbox: <code>{own.secrets.join(", ")}</code>
            </li>
          )}
          {!!own?.rules.length && (
            <li>
              Network rules for only this sandbox: <code>{own.rules.join(", ")}</code>
            </li>
          )}
          {otherMcp.length > 0 && (
            <li>
              Connected MCP servers: <code>{otherMcp.join(", ")}</code>
            </li>
          )}
          <li>Environment variables and a custom image, if you set them. sbx doesn&apos;t report these.</li>
        </ul>
      </section>
    </div>
  );
}

function Recreate({ box, busy, onStop, onDone }: { box: SandboxDetails; busy: boolean; onStop: () => void; onDone: () => void }) {
  const { data: own, error: ownError, reload: loadOwn } = useList<SandboxOwn>(`/sandboxes/${encodeURIComponent(box.name)}/own`);
  const [settings, setSettings] = useState<Settings>();
  const [review, setReview] = useState(false);
  const [keep, setKeep] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const part = useRef<HTMLElement>(null);
  const stage = !settings ? "closed" : review ? "review" : "form";
  const shown = useRef(stage);
  useLayoutEffect(() => {
    if (shown.current === stage) return;
    shown.current = stage;
    part.current?.scrollIntoView({ block: "start" });
    part.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }, [stage]);
  const set = (change: Partial<Settings>) => setSettings((s) => ({ ...s!, ...change }));
  const now = settingsOf(box);
  const kitNames = (kits: string[]) => kits.map((k) => /dir=(?:.*\/)?([^/&]+)/.exec(k)?.[1] ?? k).join(", ") || "none";

  async function send() {
    setSending(true);
    setError("");
    try {
      await api(`/sandboxes/${encodeURIComponent(box.name)}/recreate`, "POST", {
        id: box.id,
        confirmed: true,
        agent: settings!.agent,
        agentKit: settings!.agentKit,
        kits: chosenKits(settings!.chosen, kitLines(settings!.others)),
        cpus: settings!.cpus,
        memory: settings!.memory,
        startNow: keep,
      });
      onDone();
    } catch (e) {
      setError(message(e));
      setSending(false);
    }
  }

  const facts = (s: Settings, kits: string) => [
    ["Agent", s.agentKit.trim() || agentLabel(s.agent)],
    ["Kits", kits],
    ["CPUs", s.cpus.trim() || "automatic"],
    ["Memory", s.memory.trim() || "automatic"],
  ];
  const before = facts(now, kitNames(box.kits));
  return (
    <section ref={part} className="sb-panel sb-recreate" aria-labelledby="edit-recreate">
      <div className="sb-head">
        <h2 id="edit-recreate" tabIndex={-1}>
          {review ? `Recreate ${box.name}?` : "Agent, kits, CPUs and memory"}
        </h2>
        <p>
          {review
            ? "First a test sandbox with the new settings is created and removed. Only if that works is the old sandbox deleted and created again."
            : "These are fixed when a sandbox is created. To change them, the sandbox has to be deleted and created again."}
        </p>
      </div>
      {!settings && (
        <div className="sb-form sb-add">
          <dl className="sb-facts">
            {before.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <div>
            {box.projectPath ? (
              <button onClick={() => setSettings(now)}>Change and recreate…</button>
            ) : (
              <small>This sandbox has no project folder, so it can&apos;t be recreated here.</small>
            )}
          </div>
        </div>
      )}
      {settings && !review && (
        <form
          className="sb-form sb-add"
          onSubmit={(e) => {
            e.preventDefault();
            setReview(true);
          }}
        >
          <fieldset>
            <legend>Agent</legend>
            <div className="sb-agents">
              {agents.map(([id, label, note]) => (
                <label key={id}>
                  <input
                    type="radio"
                    name="agent"
                    checked={!settings.agentKit.trim() && settings.agent === id}
                    onChange={() => set({ agent: id, agentKit: "" })}
                  />
                  <strong>{label}</strong>
                  <small>{note}</small>
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <h3>Kits from Agent Sandbox</h3>
            {box.kits.length > 0 && (
              <small>sbx doesn&apos;t report versions and other arguments of kits. Check them here, they may differ from before.</small>
            )}
            <KitPicker chosen={settings.chosen} setChosen={(chosen) => set({ chosen })} />
          </div>
          <div>
            <label htmlFor="edit-kits">Other kits</label>
            <small id="edit-kits-hint">One per line, then arguments as name=value. Don&apos;t put secrets in arguments.</small>
            <textarea
              id="edit-kits"
              aria-describedby="edit-kits-hint"
              rows={3}
              spellCheck={false}
              placeholder="docker.io/sbx/playwright:1.61.1"
              value={settings.others}
              onChange={(e) => set({ others: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="edit-agent-kit">Agent kit</label>
            <small id="edit-agent-kit-hint">Replaces the agent. Leave it empty for one of the agents above.</small>
            <input
              id="edit-agent-kit"
              aria-describedby="edit-agent-kit-hint"
              spellCheck={false}
              placeholder="docker.io/my-org/my-agent:1.0"
              value={settings.agentKit}
              onChange={(e) => set({ agentKit: e.target.value })}
            />
          </div>
          <KitCheck
            entries={[
              ...(settings.agentKit.trim() ? [{ kit: settings.agentKit.trim(), wanted: "sandbox" }] : []),
              ...kitLines(settings.others).map((kit) => ({ kit, wanted: "mixin" })),
            ]}
          />
          <div className="sb-pair">
            <div>
              <label htmlFor="edit-cpus">CPUs</label>
              <input id="edit-cpus" type="number" min={1} max={999} placeholder="Automatic" value={settings.cpus} onChange={(e) => set({ cpus: e.target.value })} />
            </div>
            <div>
              <label htmlFor="edit-memory">Memory</label>
              <input
                id="edit-memory"
                pattern="[1-9][0-9]*[mMgG]"
                title="For example 8g or 512m"
                placeholder="Automatic, or for example 8g"
                value={settings.memory}
                onChange={(e) => set({ memory: e.target.value })}
              />
            </div>
          </div>
          <div className="sb-inline">
            <button className="primary">Review</button>
            <button type="button" className="plain" onClick={() => setSettings(undefined)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {settings && review && (
        <div className="sb-form sb-add">
          <table className="sb-compare">
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Setting</span>
                </th>
                <th scope="col">Now</th>
                <th scope="col">New</th>
              </tr>
            </thead>
            <tbody>
              {facts(
                settings,
                kitNames(
                  chosenKits(settings.chosen, kitLines(settings.others)).map((k) => {
                    if (typeof k === "string") return k;
                    const id = k.source.split("/").pop();
                    // With the defaults, because the old values are unknown.
                    const defaults = catalog.find((c) => c.id === id)?.options?.map((o) => [o.arg, o.values[0]]) ?? [];
                    const args = Object.entries({ ...Object.fromEntries(defaults), ...k.args }).map(([a, v]) => `${a}=${v}`);
                    return `dir=${[id, ...args].join(" ")}`;
                  }),
                ),
              ).map(([label, value], i) => (
                <tr key={label} data-changed={value !== before[i]![1]}>
                  <th scope="row">{label}</th>
                  <td data-label="Now">{before[i]![1]}</td>
                  <td data-label="New">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Consequences box={box} own={own} settings={settings} />
          <label className="sb-check">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep the new sandbox running
          </label>
          {!box.stopped && (
            <p className="sb-hint">
              The sandbox has to be stopped first.{" "}
              <button className="link" disabled={busy || !box.running} onClick={onStop}>
                {box.running ? "Stop it now" : "Stopping…"}
              </button>
            </p>
          )}
          {!own && ownError && (
            <p role="alert">
              {ownError}{" "}
              <button className="link" onClick={() => void loadOwn()}>
                Try again
              </button>
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="sb-inline">
            <button className="danger" disabled={!own || !box.stopped || busy || sending} onClick={() => void send()}>
              {sending ? "Checking…" : "Delete and recreate"}
            </button>
            <button className="plain" disabled={sending} onClick={() => setReview(false)}>
              Back
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Changes one sandbox: ports and folders in place, everything else with a new sandbox. */
export function SandboxEdit({ name, onDone, onEnvFile }: { name: string; onDone: () => void; onEnvFile: (dir: string) => void }) {
  const base = `/sandboxes/${encodeURIComponent(name)}`;
  const { data: box, error, busy, reload, change } = useList<SandboxDetails>(`${base}/details`);
  const waiting = !!box && !box.running && !box.stopped;
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    let asking = false;
    const timer = setInterval(async () => {
      // A new request drops the answer of the one before. So a slow one has to finish first.
      if (document.hidden || busy || asking) return;
      asking = true;
      await reload();
      asking = false;
    }, moving || waiting ? 1500 : 6000);
    return () => clearInterval(timer);
  }, [reload, busy, moving, waiting]);
  async function move(action: "start" | "stop") {
    setMoving(true);
    await change(`${base}/${action}`, "POST");
    // sbx works in the background. The page follows until the state is reached or it takes too long.
    setTimeout(() => setMoving(false), 20_000);
  }
  const part: Omit<PartProps, "box"> = { busy, change: (path, method, body) => change(base + path, method, body) };
  return (
    <>
      <PageHead title={`Edit ${name}`} action={<button onClick={onDone}>Back to overview</button>}>
        Ports and folders change right away. Agent, kits, CPUs and memory need a new sandbox.
      </PageHead>
      {error && (
        <p role="alert" className="sb-note" data-tone="bad">
          {error}
        </p>
      )}
      {!box && <p className="sb-panel sb-empty sb-waiting">{error ? "No data from sbx yet." : "Asking sbx about this sandbox…"}</p>}
      {box?.envFile && (
        <div className="sb-note">
          <span>
            This project has an <code>sbxenv.yaml</code>. Changes made here are not in the file. Add them there too, so the next
            sandbox gets them.
          </span>
          <button onClick={() => onEnvFile(box.projectPath)}>Open sbxenv.yaml</button>
        </div>
      )}
      {box && (
        <>
          <Ports box={box} {...part} />
          <Folders box={box} {...part} onStart={() => void move("start")} />
          <Recreate box={box} busy={busy} onStop={() => void move("stop")} onDone={onDone} />
        </>
      )}
    </>
  );
}
