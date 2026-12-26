"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EnvCheck, EnvFileView } from "@/lib/sandbox-kits";
import { FolderPicker } from "./SandboxCreate";
import { Fact } from "./SandboxKits";
import { api, message } from "./sandbox-api";
import { Ask, Command, PageHead } from "./sandbox-ui";

interface Editing {
  file: EnvFileView;
  content: string;
}
const edited = (e?: Editing) => !!e && e.content !== e.file.content;

/** Edits survive a look at another view. In memory only, because the file may contain secrets. */
const kept: { editing?: Editing } = {};

function Summary({ check }: { check: EnvCheck }) {
  const { start } = check;
  if (!start.exists) return null;
  if (!start.ok) {
    return (
      <div className="sb-note" data-tone="bad" role="alert">
        <p>
          <strong>sbx does not accept this file.</strong> {start.error}
        </p>
      </div>
    );
  }
  const { sandbox } = start;
  return (
    <section className="sb-panel sb-start" aria-labelledby="env-start">
      <h2 id="env-start">
        {start.conflict ? "The name is taken" : sandbox ? `Sandbox ${start.name} exists` : `Create ${start.name} from this file`}
      </h2>
      {start.conflict && (
        <p role="alert">
          <strong>{start.name}</strong> is already the sandbox of <code>{start.conflict}</code>. Change the name in this file.
        </p>
      )}
      {start.hostCommands.length > 0 && (
        <div className="sb-note" data-tone="bad">
          <div>
            <strong>This file runs commands on this computer, outside the sandbox:</strong>
            <ul>
              {start.hostCommands.map((command, i) => (
                <li key={i}>
                  <code>{command}</code>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <dl className="sb-facts">
        <Fact name="Agent" values={start.agent ? [start.agent] : []} />
        <Fact name="Kits" values={start.kits} />
        <Fact name="Folders" values={start.folders} />
        <Fact name="Ports" values={start.ports} />
        <Fact name="Options" values={start.options} />
      </dl>
      {check.run && (
        <div>
          <h3>{sandbox ? "Start it" : "Create and start it"}</h3>
          <p>Run this in your own terminal. sbx shows its plan there and asks before it changes anything.</p>
          <Command label={sandbox ? "Start the sandbox" : "Create and start the sandbox"} command={check.run} />
        </div>
      )}
      {check.recreate && sandbox && sandbox.differences.length > 0 && (
        <div>
          <h3>Not active yet</h3>
          <p>The sandbox was created without these settings. They only apply after you create it again:</p>
          <ul>
            {sandbox.differences.map((d, i) => (
              <li key={i}>
                <code>{d}</code>
              </li>
            ))}
          </ul>
          <p>
            This command removes the sandbox first. Installed tools, sessions and everything else outside the shared folders
            are lost.
          </p>
          <Command label="Remove the sandbox and create it again" command={check.recreate} />
        </div>
      )}
      {sandbox?.fileWritable && (
        <p>
          The agent in this sandbox can change <code>sbxenv.yaml</code>. Read the plan before you confirm it.
        </p>
      )}
      <details>
        <summary>Full plan from sbx</summary>
        <pre tabIndex={0}>{start.plan}</pre>
      </details>
    </section>
  );
}

export function SandboxEnvFile({ initial }: { initial?: EnvFileView }) {
  const [editing, setEditing] = useState<Editing | undefined>(() =>
    initial && !edited(kept.editing) ? { file: initial, content: initial.content } : kept.editing,
  );
  // A file from "New sandbox" waits here if there are unsaved edits.
  const [next, setNext] = useState(() => (initial && edited(kept.editing) ? initial : undefined));
  const [dir, setDir] = useState((initial ?? editing?.file)?.dir ?? "");
  const [browsing, setBrowsing] = useState(false);
  const [check, setCheck] = useState<EnvCheck>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "Opening…" | "Saving…" | "Checking…">("");
  const latest = useRef(0);
  useEffect(() => {
    kept.editing = editing;
  }, [editing]);

  const runCheck = useCallback(async (file: EnvFileView) => {
    const request = ++latest.current;
    setCheck(undefined);
    if (!file.exists) return setBusy("");
    setBusy("Checking…");
    try {
      const result = await api<EnvCheck>("/env-check", "POST", { dir: file.dir });
      if (request === latest.current) setCheck(result);
    } catch (e) {
      if (request === latest.current) setError(message(e));
    }
    if (request === latest.current) setBusy("");
  }, []);
  const first = useRef(editing?.file);
  useEffect(() => {
    const requests = latest;
    if (first.current) void runCheck(first.current);
    return () => {
      requests.current++;
    };
  }, [runCheck]);

  function show(file: EnvFileView) {
    setEditing({ file, content: file.content });
    setDir(file.dir);
    setBrowsing(false);
    setError("");
    void runCheck(file);
  }
  async function open(folder: string) {
    setError("");
    setBusy("Opening…");
    try {
      const file = await api<EnvFileView>("/env-file?" + new URLSearchParams({ dir: folder }));
      if (edited(editing)) {
        setNext(file);
        setBusy("");
      } else show(file);
    } catch (e) {
      setError(message(e));
      setBusy("");
    }
  }
  async function save({ file, content }: Editing) {
    setError("");
    setBusy("Saving…");
    try {
      const saved = await api<EnvFileView>("/env-file", "PUT", {
        dir: file.dir,
        content,
        previous: file.exists ? file.content : null,
      });
      setEditing({ file: saved, content: saved.content });
      await runCheck(saved);
    } catch (e) {
      setError(message(e));
      setBusy("");
    }
  }
  const dirty = edited(editing);
  return (
    <>
      <PageHead title="Environment file">
        An <code>sbxenv.yaml</code> in the project folder describes its sandbox: agent, kits, extra folders and ports. Commit
        it, and everyone who works on the project gets the same sandbox.
      </PageHead>
      <form
        className="sb-panel sb-form"
        onSubmit={(e) => {
          e.preventDefault();
          void open(dir);
        }}
      >
        <div>
          <label htmlFor="env-dir">Project folder</label>
          <div className="sb-inline">
            <input
              id="env-dir"
              required
              spellCheck={false}
              placeholder="~/projects/…"
              value={dir}
              onChange={(e) => setDir(e.target.value)}
            />
            <button type="button" aria-expanded={browsing} onClick={() => setBrowsing(!browsing)}>
              {browsing ? "Close" : "Browse"}
            </button>
            <button className={editing ? undefined : "primary"} disabled={!!busy}>
              Open
            </button>
          </div>
          {browsing && <FolderPicker start={dir || "~"} onPick={setDir} />}
        </div>
      </form>
      {next && (
        <Ask
          label="Unsaved changes"
          confirm="Discard changes"
          danger
          busy={!!busy}
          onConfirm={async () => show(next)}
          onClose={() => setNext(undefined)}
        >
          Your changes to <code>{editing?.file.path}</code> are not saved. Discard them and{" "}
          {next.path === editing?.file.path ? "load the file from disk" : <>open <code>{next.path}</code></>}?
        </Ask>
      )}
      {error && (
        <p className="sb-note" data-tone="bad" role="alert">
          {error}
        </p>
      )}
      {editing && (
        <form
          className="sb-panel sb-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void save(editing);
          }}
        >
          <div className="sb-inline">
            <label htmlFor="env-content" className="mono">
              {editing.file.path}
            </label>
            {!editing.file.exists && <span className="sb-tag">New, not saved yet</span>}
          </div>
          <textarea
            id="env-content"
            rows={Math.min(28, Math.max(14, editing.content.split("\n").length + 1))}
            spellCheck={false}
            autoCapitalize="off"
            value={editing.content}
            onChange={(e) => setEditing({ ...editing, content: e.target.value })}
          />
          <div className="sb-inline">
            <button className="primary" disabled={!!busy || (editing.file.exists && !dirty)}>
              Save and check
            </button>
            {editing.file.exists && (
              <button type="button" disabled={!!busy} onClick={() => void open(editing.file.dir)}>
                Reload
              </button>
            )}
            <small role="status">
              {busy || (dirty && editing.file.exists ? "Unsaved changes" : check?.start.exists && check.start.ok ? "Saved. sbx accepts the file." : "")}
            </small>
          </div>
          <small>
            This file can run commands on this computer, and an agent that can write to the folder can change it. The dashboard
            only checks it. It never applies it.
          </small>
        </form>
      )}
      {check && !dirty && <Summary check={check} />}
    </>
  );
}
