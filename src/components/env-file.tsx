"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EnvCheck, EnvFileView } from "@/lib/sandbox-kits";
import { api, message } from "./sandbox-api";
import { Ask, Command } from "./sandbox-ui";
import { Fact } from "./SandboxKits";

export const readEnvFile = (dir: string) => api<EnvFileView>("/env-file?" + new URLSearchParams({ dir }));

/** Saves a sbxenv.yaml and lets sbx check it. */
export function useEnvFile() {
  /** The file as it is on disk, as far as the page knows. */
  const [file, setFile] = useState<EnvFileView>();
  const [check, setCheck] = useState<EnvCheck>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "Opening…" | "Saving…" | "Checking…">("");
  /** Set if saving would replace a file with other content. */
  const [replacing, setReplacing] = useState<{ found: EnvFileView; text: string }>();
  const latest = useRef(0);
  useEffect(() => {
    const requests = latest;
    return () => {
      requests.current++;
    };
  }, []);

  /** Runs one task at a time; a newer one makes the result of an older one irrelevant. */
  const run = useCallback(async (label: typeof busy, task: (current: () => boolean) => Promise<void>) => {
    const request = ++latest.current;
    const current = () => request === latest.current;
    setError("");
    setReplacing(undefined);
    setBusy(label);
    try {
      await task(current);
    } catch (e) {
      if (current()) setError(message(e));
    }
    if (current()) setBusy("");
  }, []);

  const runCheck = useCallback(async (found: EnvFileView, current: () => boolean) => {
    if (!current()) return;
    setFile(found);
    if (!found.exists) return setCheck(undefined);
    setBusy("Checking…");
    const result = await api<EnvCheck>("/env-check", "POST", { dir: found.dir });
    if (current()) setCheck(result);
  }, []);

  const write = (text: string, before: EnvFileView) =>
    run("Saving…", async (current) => {
      const previous = before.exists ? before.content : null;
      await runCheck(await api<EnvFileView>("/env-file", "PUT", { dir: before.dir, content: text, previous }), current);
    });

  return {
    file,
    check,
    error,
    busy,
    replacing,
    setReplacing,
    write,
    open: useCallback(
      (dir: string, onFile: (file: EnvFileView) => void) =>
        run("Opening…", async (current) => {
          const found = await readEnvFile(dir);
          if (!current()) return;
          onFile(found);
          await runCheck(found, current);
        }),
      [run, runCheck],
    ),
    async save(dir: string, text: string) {
      let next: (() => Promise<void>) | undefined;
      await run("Saving…", async (current) => {
        const found = await readEnvFile(dir);
        if (!current()) return;
        if (found.exists && found.content === text) await runCheck(found, current);
        else if (found.exists && (found.path !== file?.path || found.content !== file.content)) setReplacing({ found, text });
        else next = () => write(text, found);
      });
      await next?.();
    },
  };
}

type EnvFileState = ReturnType<typeof useEnvFile>;

/** Errors, the question before replacing a file, and what sbx makes of the saved one. */
export function EnvResult({ env, text }: { env: EnvFileState; text: string }) {
  const { file, check, error, busy, replacing } = env;
  return (
    <>
      {error && (
        <p className="sb-note" data-tone="bad" role="alert">
          {error}
        </p>
      )}
      {replacing && (
        <Ask
          label="Replace the file"
          confirm="Replace file"
          danger
          busy={!!busy}
          onConfirm={() => env.write(replacing.text, replacing.found)}
          onClose={() => env.setReplacing(undefined)}
        >
          <code>{replacing.found.path}</code> already has other content. Replace it with the text above?
        </Ask>
      )}
      {check && file?.content === text && <Summary check={check} stale={!!busy} />}
    </>
  );
}

function Summary({ check, stale }: { check: EnvCheck; stale: boolean }) {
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
    <section className="sb-panel sb-start" aria-labelledby="env-start" aria-busy={stale}>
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
