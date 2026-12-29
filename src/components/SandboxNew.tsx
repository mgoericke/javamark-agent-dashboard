"use client";

import { useState } from "react";
import { SandboxEnvFile } from "./SandboxEnvFile";
import { SandboxWizard } from "./SandboxWizard";
import { PageHead, useKept } from "./sandbox-ui";

const ways = [
  ["guided", "Step by step", "Choose project, agent and kits. The dashboard can create the sandbox right away."],
  ["file", "Your own sbxenv.yaml", "Write, paste or open the file of a project. You start the sandbox with a command in your terminal."],
] as const;
export type Way = (typeof ways)[number][0];

/** The one place for new sandboxes: guided, or with a file. Both keep their input when you switch. */
export function SandboxNew({
  initialDir,
  onDone,
  onSecrets,
  onKits,
}: {
  /** Opens the file of this folder. */
  initialDir?: string;
  onDone: () => void;
  onSecrets: () => void;
  onKits: () => void;
}) {
  const [way, setWay] = useKept<Way>("way", "guided");
  /** A folder whose file the guided way found. */
  const [dir, setDir] = useState(initialDir);
  return (
    <>
      <PageHead title="New sandbox">
        The agent only sees the project folder you choose. Network access goes through the proxy and is limited to the
        allowed domains.
      </PageHead>
      <fieldset className="sb-new">
        <legend className="sr-only">How do you want to set it up?</legend>
        <div className="sb-agents">
          {ways.map(([id, label, note]) => (
            <label key={id}>
              <input
                type="radio"
                name="way"
                checked={way === id}
                onChange={() => {
                  setDir(undefined);
                  setWay(id);
                }}
              />
              <strong>{label}</strong>
              <small>{note}</small>
            </label>
          ))}
        </div>
      </fieldset>
      {way === "guided" ? (
        <SandboxWizard
          onDone={onDone}
          onSecrets={onSecrets}
          onKits={onKits}
          onEnvFile={(folder) => {
            setDir(folder);
            setWay("file");
          }}
        />
      ) : (
        <SandboxEnvFile initialDir={dir} />
      )}
    </>
  );
}
