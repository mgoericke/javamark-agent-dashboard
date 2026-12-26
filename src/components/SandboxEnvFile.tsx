"use client";

import { useEffect, useRef, useState } from "react";
import { envExamples } from "@/lib/agent-sandbox/examples";
import type { EnvFileView } from "@/lib/sandbox-kits";
import { EnvResult, useEnvFile } from "./env-file";
import { FolderField } from "./FolderField";
import { Ask, PageHead, useKept } from "./sandbox-ui";

/** The text, and what it was before the user changed it. */
interface Editor {
  text: string;
  base: string;
  dir: string;
}

export function SandboxEnvFile({ initialDir }: { initialDir?: string }) {
  const [editor, setEditor] = useKept<Editor>("env-editor", { text: "", base: "", dir: "" });
  const [next, setNext] = useState<{ what: string; text: string }>();
  const [note, setNote] = useState("");
  const env = useEnvFile();
  const { text, base, dir } = editor;

  function load(what: string, content: string) {
    setNote("");
    if (text.trim() && text !== base && text !== content && text !== env.file?.content) setNext({ what, text: content });
    else setEditor((e) => ({ ...e, text: content, base: content }));
  }
  function found(file: EnvFileView) {
    if (file.exists) load(file.path, file.content);
    else setNote("No sbxenv.yaml in this folder yet. Saving creates it.");
  }
  const start = useRef({ dir: initialDir, found });
  const { open } = env;
  useEffect(() => {
    const { dir: folder, found: onFile } = start.current;
    if (!folder) return;
    setEditor((e) => ({ ...e, dir: folder }));
    void open(folder, onFile);
  }, [open, setEditor]);

  const saved = env.file?.exists && env.file.content === text;
  return (
    <>
      <PageHead title="Environment file">
        An <code>sbxenv.yaml</code> describes the sandbox of a project: agent, kits, extra folders and ports. Commit it, and
        everyone who works on the project gets the same sandbox.
      </PageHead>
      <form
        className="sb-panel sb-editor"
        onSubmit={(e) => {
          e.preventDefault();
          setNote("");
          void env.save(dir, text);
        }}
      >
        <div>
          <label htmlFor="env-content">sbxenv.yaml</label>
          <small id="env-content-hint">Type or paste it, or start with an example.</small>
        </div>
        <div className="sb-chips" role="group" aria-label="Examples">
          {envExamples.map((example) => (
            <button type="button" key={example.id} title={example.about} onClick={() => load(`the example ${example.label}`, example.content)}>
              {example.label}
            </button>
          ))}
        </div>
        {next && (
          <Ask
            label="Replace your text"
            confirm="Replace text"
            danger
            busy={false}
            onConfirm={async () => setEditor((e) => ({ ...e, text: next.text, base: next.text }))}
            onClose={() => setNext(undefined)}
          >
            Your text is not saved. Replace it with {next.what}?
          </Ask>
        )}
        <textarea
          id="env-content"
          aria-describedby="env-content-hint"
          required
          rows={18}
          spellCheck={false}
          autoCapitalize="off"
          placeholder={'schemaVersion: "1"\nname: my-project\nagent: claude\nworkspace: .'}
          value={text}
          onChange={(e) => setEditor({ ...editor, text: e.target.value })}
        />
        <FolderField
          id="env-dir"
          hint="Only needed to save and check the file."
          required
          value={dir}
          onChange={(folder) => setEditor((e) => ({ ...e, dir: folder }))}
        >
          <button type="button" disabled={!!env.busy || !dir.trim()} onClick={() => void env.open(dir, found)}>
            Open its file
          </button>
        </FolderField>
        <div className="sb-inline">
          <button className="primary" disabled={!!env.busy}>
            Save and check
          </button>
          <small role="status">
            {env.busy || note || (saved && env.check?.start.exists && env.check.start.ok ? "Saved. sbx accepts the file." : "")}
          </small>
        </div>
        <small>
          The file can run commands on this computer, and an agent that can write to the folder can change it. The dashboard
          saves and checks it, but never applies it.
        </small>
      </form>
      <EnvResult env={env} text={text} />
    </>
  );
}
