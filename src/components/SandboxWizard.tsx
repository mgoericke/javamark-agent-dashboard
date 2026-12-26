"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { envExamples } from "@/lib/agent-sandbox/examples";
import type { KitSetting } from "@/lib/agent-sandbox/backend/types";
import type { SecretRow } from "@/lib/sandbox-access";
import { catalogAllowed, chosenKits, presetOf, type ChosenKits } from "@/lib/sandbox-catalog";
import { EnvResult, readEnvFile, useEnvFile } from "./env-file";
import { FolderField } from "./FolderField";
import { KitPicker } from "./KitPicker";
import { KitCheck, kitLines } from "./SandboxKits";
import { api, message } from "./sandbox-api";
import { Ask, PageHead, remember, useKept, useList } from "./sandbox-ui";

const agents = [
  ["claude-code", "Claude Code", "Anthropic, CLI agent"],
  ["codex", "Codex", "OpenAI, CLI agent"],
  ["opencode", "OpenCode", "Open source, many models"],
];
const steps = ["Project", "Starting point", "Kits", "Review"];

export interface Wizard {
  step: number;
  path: string;
  /** Follows the folder until it is typed. */
  name?: string;
  agent: string;
  /** Id of an example, or empty. */
  start: string;
  chosen: ChosenKits;
  others: string;
  agentKit: string;
  /** Changes made in the review, and the generated text they were made to. */
  edited?: { text: string; from: string };
}
export const emptyWizard: Wizard = {
  step: 0, path: "", agent: "claude-code", start: "", chosen: {}, others: "", agentKit: "",
};

const nameOf = (path: string) =>
  (path.split("/").filter((p) => p && p !== "~").pop() ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);

/** True if the folder already has a sbxenv.yaml. A path that is still being typed has none. */
function useHasFile(path: string) {
  const [found, setFound] = useState("");
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      if (!path.trim()) return;
      readEnvFile(path).then(
        (file) => {
          if (current && file.exists) setFound(path);
        },
        () => {},
      );
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path]);
  return !!path && found === path;
}

interface StepProps {
  wizard: Wizard;
  set: (change: Partial<Wizard>) => void;
}

function Project({ wizard, set, onEnvFile }: StepProps & { onEnvFile: (dir: string) => void }) {
  const hasFile = useHasFile(wizard.path);
  return (
    <>
      <FolderField
        id="sandbox-path"
        hint="The agent can read and change this folder. Other files on this computer are not shared."
        required
        value={wizard.path}
        onChange={(path) => set({ path })}
        note={
          hasFile && (
            <>
              This folder already has an <code>sbxenv.yaml</code>.{" "}
              <button type="button" className="link" onClick={() => onEnvFile(wizard.path)}>
                Use it instead
              </button>
            </>
          )
        }
      />
      <div>
        <label htmlFor="sandbox-name">Name</label>
        <small id="sandbox-name-hint">Lowercase letters, digits and hyphens.</small>
        <input
          id="sandbox-name"
          aria-describedby="sandbox-name-hint"
          required
          minLength={2}
          maxLength={63}
          pattern="[a-z0-9][a-z0-9\-]*[a-z0-9]"
          title="Lowercase letters, digits and hyphens"
          spellCheck={false}
          placeholder="order-service"
          value={wizard.name ?? nameOf(wizard.path)}
          onChange={(e) => set({ name: e.target.value })}
        />
      </div>
      <fieldset>
        <legend>Agent</legend>
        <div className="sb-agents">
          {agents.map(([id, label, note]) => (
            <label key={id}>
              <input type="radio" name="agent" checked={wizard.agent === id} onChange={() => set({ agent: id })} />
              <strong>{label}</strong>
              <small>{note}</small>
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

function kitsOf(start: string) {
  const { chosen, others } = presetOf(start);
  return { chosen, others: others.join("\n") };
}

function StartingPoint({ wizard, set }: StepProps) {
  const [asking, setAsking] = useState<string>();
  const before = kitsOf(wizard.start);
  const changed =
    JSON.stringify([wizard.chosen, wizard.others]) !== JSON.stringify([before.chosen, before.others]) &&
    (Object.keys(wizard.chosen).length > 0 || !!wizard.others.trim());
  const apply = (start: string) => set({ start, ...kitsOf(start) });
  const label = envExamples.find((e) => e.id === asking)?.label;
  return (
    <fieldset>
      <legend>What does the sandbox need?</legend>
      <small>An example selects kits and settings. You can change them in the next steps. Your name and agent stay.</small>
      <div className="sb-agents">
        {[{ id: "", label: "Empty", about: "Only the agent" }, ...envExamples].map((e) => (
          <label key={e.id}>
            <input
              type="radio"
              name="start"
              checked={wizard.start === e.id}
              onChange={() => (changed ? setAsking(e.id) : apply(e.id))}
            />
            <strong>{e.label}</strong>
            <small>{e.about}</small>
          </label>
        ))}
      </div>
      {asking !== undefined && (
        <Ask
          label="Replace the kits"
          confirm="Replace kits"
          busy={false}
          onConfirm={async () => apply(asking)}
          onClose={() => setAsking(undefined)}
        >
          Replace the kits you chose with {label ? `the ones of ${label}` : "an empty selection"}?
        </Ask>
      )}
    </fieldset>
  );
}

function Kits({ wizard, set, onKits }: StepProps & { onKits: () => void }) {
  const { data } = useList<KitSetting[]>("/kit-settings");
  return (
    <>
      <div>
        <h2>Kits from Agent Sandbox</h2>
        <small>Kits add tools and settings. You can&apos;t change them after the sandbox is created.</small>
        {!catalogAllowed(data) && (
          <p className="sb-hint">
            Your sbx settings don&apos;t allow kits from this source yet.{" "}
            <button type="button" className="link" onClick={onKits}>
              Allow it under Kits
            </button>
          </p>
        )}
        <KitPicker chosen={wizard.chosen} setChosen={(chosen) => set({ chosen })} />
      </div>
      <div>
        <label htmlFor="sandbox-kits">Other kits</label>
        <small id="sandbox-kits-hint">
          One per line: a registry reference, git+https://… or a local path (~/…), then arguments as name=value. Don&apos;t put
          secrets in arguments.
        </small>
        <textarea
          id="sandbox-kits"
          aria-describedby="sandbox-kits-hint"
          rows={3}
          spellCheck={false}
          placeholder="docker.io/sbx/playwright:1.61.1"
          value={wizard.others}
          onChange={(e) => set({ others: e.target.value })}
        />
      </div>
      <div>
        <label htmlFor="sandbox-agent-kit">Agent kit</label>
        <small id="sandbox-agent-kit-hint">Replaces the agent, for example with your own version of it.</small>
        <input
          id="sandbox-agent-kit"
          aria-describedby="sandbox-agent-kit-hint"
          spellCheck={false}
          placeholder="docker.io/my-org/my-agent:1.0"
          value={wizard.agentKit}
          onChange={(e) => set({ agentKit: e.target.value })}
        />
      </div>
      <KitCheck
        entries={[
          ...(wizard.agentKit.trim() ? [{ kit: wizard.agentKit.trim(), wanted: "sandbox" }] : []),
          ...kitLines(wizard.others).map((kit) => ({ kit, wanted: "mixin" })),
        ]}
      />
    </>
  );
}

const inputOf = (w: Wizard) => ({
  name: w.name ?? nameOf(w.path),
  agent: w.agent,
  projectPath: w.path,
  kits: chosenKits(w.chosen, kitLines(w.others)),
  agentKit: w.agentKit,
  start: w.start,
});

const fileOnlyNames: Record<string, string> = {
  ports: "ports", env: "environment variables", sandboxOptions: "memory and other limits", lifecycle: "commands on this computer",
};

function Review({ wizard, set, onCreated, onSecrets }: StepProps & { onCreated: () => void; onSecrets: () => void }) {
  const [generated, setGenerated] = useState<string>();
  const [draftError, setDraftError] = useState("");
  const [error, setError] = useState("");
  const [keep, setKeep] = useState(true);
  const [sending, setSending] = useState(false);
  const { data: secrets } = useList<SecretRow[]>("/secrets");
  const env = useEnvFile();
  const input = JSON.stringify(inputOf(wizard));
  useEffect(() => {
    let current = true;
    api<{ content: string }>("/env-draft", "POST", JSON.parse(input)).then(
      (d) => {
        if (current) setGenerated(d.content);
      },
      (e) => {
        if (current) setDraftError(message(e));
      },
    );
    return () => {
      current = false;
    };
  }, [input]);
  const { edited } = wizard;
  const text = edited?.text ?? generated ?? "";
  const outdated = edited && generated !== undefined && edited.from !== generated;
  const fileOnly = presetOf(wizard.start).fileOnly.map((key) => fileOnlyNames[key] ?? key);
  const reason = edited
    ? "Not possible with your changes to the file: this way only uses the folder, name, agent and kits from the steps before."
    : fileOnly.length
      ? `Not possible here: ${fileOnly.join(" and ")} only work through the file.`
      : "";
  async function create() {
    setSending(true);
    setError("");
    try {
      await api("/sandboxes", "POST", { ...inputOf(wizard), startNow: keep });
      onCreated();
    } catch (e) {
      setError(message(e));
      setSending(false);
    }
  }
  const global = secrets?.filter((s) => s.scope === "global" && !s.internal).map((s) => s.name) ?? [];
  return (
    <div className="sb-review">
      <div>
        <label htmlFor="wizard-content">sbxenv.yaml</label>
        <small id="wizard-content-hint">This is your sandbox as a file. You can change it here.</small>
        <textarea
          id="wizard-content"
          aria-describedby="wizard-content-hint"
          rows={16}
          spellCheck={false}
          autoCapitalize="off"
          readOnly={generated === undefined}
          value={text}
          onChange={(e) =>
            set({ edited: e.target.value === generated ? undefined : { text: e.target.value, from: edited?.from ?? generated! } })
          }
        />
        {draftError && <p role="alert">{draftError}</p>}
        <p className="sb-reserve" role="status">
          {edited && (
            <>
              {outdated ? "You changed earlier steps after you edited this text. They are not in it. " : "You changed this text. "}
              <button type="button" className="link" onClick={() => set({ edited: undefined })}>
                Discard my changes
              </button>
            </>
          )}
        </p>
      </div>
      <div className="sb-ways">
        <section aria-labelledby="way-create">
          <h2 id="way-create">Create it now</h2>
          <p>
            {reason ||
              "The dashboard creates the sandbox and writes no file. It gets the filtered IntelliJ access if you registered it."}
          </p>
          <label className="sb-check">
            <input type="checkbox" checked={keep} disabled={!!reason} onChange={(e) => setKeep(e.target.checked)} /> Keep it running
          </label>
          <button type="button" className={reason ? undefined : "primary"} disabled={!!reason || sending} onClick={() => void create()}>
            Create sandbox
          </button>
        </section>
        <section aria-labelledby="way-file">
          <h2 id="way-file">Save the file</h2>
          <p>
            For everyone on the project. You start it in your terminal, where sbx asks first. The IntelliJ access is not added by
            itself.
          </p>
          <button
            type="button"
            className={reason ? "primary" : undefined}
            disabled={!!env.busy || !text.trim()}
            onClick={() => void env.save(wizard.path, text)}
          >
            Save sbxenv.yaml
          </button>
          <small role="status">{env.busy || (env.file?.exists && env.file.content === text ? `Saved in ${env.file.dir}` : "")}</small>
        </section>
      </div>
      {error && <p role="alert">{error}</p>}
      <EnvResult env={env} text={text} />
      <small>
        The sandbox gets all global secrets{global.length > 0 && <>: <code>{global.join(", ")}</code></>}.{" "}
        <button type="button" className="link" onClick={onSecrets}>
          Manage secrets
        </button>{" "}
        The first sandbox for an agent can take a few minutes, because sbx downloads its image.
      </small>
    </div>
  );
}

export function SandboxWizard({
  onDone,
  onSecrets,
  onKits,
  onEnvFile,
}: {
  onDone: () => void;
  onSecrets: () => void;
  onKits: () => void;
  onEnvFile: (dir: string) => void;
}) {
  const [wizard, setWizard] = useKept<Wizard>("wizard", emptyWizard);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const set = (change: Partial<Wizard>) => setWizard((w) => ({ ...w, ...change }));
  const { step } = wizard;
  const shown = useRef(step);
  useLayoutEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    form.current?.closest(".sandbox-area")?.scrollTo(0, 0);
    form.current?.querySelector<HTMLElement>("[aria-current=step]")?.focus();
  }, [step]);

  async function go(to: number) {
    setError("");
    if (to > step && !form.current?.reportValidity()) return;
    if (step === 0 && to > 0) {
      setChecking(true);
      try {
        await readEnvFile(wizard.path);
      } catch (e) {
        return setError(message(e));
      } finally {
        setChecking(false);
      }
    }
    set({ step: to });
  }
  function finish() {
    // The page closes in the same step, so its own effect would not store this anymore.
    remember("wizard", emptyWizard);
    onDone();
  }
  const pages: ReactNode[] = [
    <Project key="project" wizard={wizard} set={set} onEnvFile={onEnvFile} />,
    <StartingPoint key="start" wizard={wizard} set={set} />,
    <Kits key="kits" wizard={wizard} set={set} onKits={onKits} />,
    <Review key="review" wizard={wizard} set={set} onCreated={finish} onSecrets={onSecrets} />,
  ];
  return (
    <>
      <PageHead title="New sandbox">
        The agent only sees the project folder you choose. Network access goes through the proxy and is limited to the
        allowed domains.
      </PageHead>
      <form
        ref={form}
        className="sb-panel sb-wizard"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (step < 3) void go(step + 1);
        }}
      >
        <ol className="sb-progress">
          {steps.map((label, i) => (
            <li key={label} data-done={i < step}>
              <button type="button" aria-current={i === step ? "step" : undefined} disabled={checking} onClick={() => void go(i)}>
                <span>{i + 1}</span> {label}
              </button>
            </li>
          ))}
        </ol>
        <div className="sb-form">{pages[step]}</div>
        <footer>
          <button type="button" disabled={step === 0} onClick={() => void go(step - 1)}>
            Back
          </button>
          <button type="button" className="plain" onClick={finish}>
            Cancel
          </button>
          <p role="alert">{error}</p>
          {step < 3 && (
            <button className="primary" disabled={checking}>
              Next
            </button>
          )}
        </footer>
      </form>
    </>
  );
}
