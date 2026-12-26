"use client";

import { useState, type ReactNode } from "react";
import type { KitInfo, KitSetting, KitSettingKey } from "@/lib/agent-sandbox/backend/types";
import { CATALOG_SOURCE, catalogAllowed } from "@/lib/sandbox-catalog";
import { KitCatalog } from "./KitPicker";
import { api, message } from "./sandbox-api";
import { Ask, PageHead, Pill, useList } from "./sandbox-ui";

export const kitLines = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

type Result = { kit: string; wanted?: string } & ({ info: KitInfo } | { error: string });
const kinds: Record<string, string> = { sandbox: "Agent kit", mixin: "Add-on kit" };

/** Lets sbx load kits and shows what they would do. */
export function KitCheck({ entries, submit }: { entries: { kit: string; wanted?: string }[]; submit?: boolean }) {
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    setResults(
      await Promise.all(
        entries.map((entry) =>
          api<KitInfo>("/kit-check", "POST", { kit: entry.kit }).then(
            (info) => ({ ...entry, info }),
            (e) => ({ ...entry, error: message(e) }),
          ),
        ),
      ),
    );
    setBusy(false);
  }
  const shown = results.filter((r) => entries.some((e) => e.kit === r.kit && e.wanted === r.wanted));
  return (
    <div>
      <button type="button" className={submit ? "primary" : undefined} disabled={busy || !entries.length} onClick={() => void check()}>
        {busy ? "Checking…" : entries.length > 1 ? "Check kits" : "Check kit"}
      </button>
      <div role="status">
        {shown.length > 0 && (
          <ul className="sb-kits">
            {shown.map((r, i) => (
              <li key={i}>
                {"error" in r ? (
                  <>
                    <Pill tone="bad">Not usable</Pill> <code>{r.kit}</code>
                    <p>{r.error}</p>
                  </>
                ) : (
                  <>
                    <Pill tone={r.wanted && r.info.kind !== r.wanted ? "bad" : "ok"}>{kinds[r.info.kind] ?? r.info.kind}</Pill>{" "}
                    <strong>{r.info.name}</strong>
                    {r.wanted && r.info.kind !== r.wanted && (
                      <p>
                        {r.wanted === "mixin"
                          ? "This is an agent kit. Enter it in the field Agent kit."
                          : "This is not an agent kit. Enter it under Add-on kits."}
                      </p>
                    )}
                    {r.info.description && <p>{r.info.description}</p>}
                    <dl className="sb-facts">
                      <Fact name="Opens domains" values={r.info.domains} />
                      <Fact name="Runs in the sandbox" values={r.info.installs} />
                      <Fact
                        name="Arguments"
                        values={r.info.args.map((a) => a.name + (a.required ? " (required)" : a.default ? `=${a.default}` : ""))}
                      />
                    </dl>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function Fact({ name, values }: { name: string; values: string[] }) {
  if (!values.length) return null;
  return (
    <div>
      <dt>{name}</dt>
      {values.map((value, i) => (
        <dd key={i}>
          <code>{value}</code>
        </dd>
      ))}
    </div>
  );
}

interface Field {
  key: KitSettingKey;
  label: string;
  hint: ReactNode;
  /** Label of the checkbox of an on/off setting. */
  toggle?: string;
  rows?: number;
  placeholder?: string;
  show?: (value: unknown) => string;
  read?: (text: string) => unknown;
  /** Asks first if the new value makes sbx accept more. */
  warn?: (value: unknown) => string | false;
}

const fields: Field[] = [
  {
    key: "kit.allowedSources",
    label: "Allowed sources",
    hint: "One prefix per line, such as ghcr.io/my-org/. sbx refuses kits from anywhere else. * allows every remote source.",
    rows: 4,
    show: (v) => (Array.isArray(v) ? v.join("\n") : ""),
    read: kitLines,
    warn: (v) =>
      Array.isArray(v) &&
      v.includes("*") &&
      "Allow kits from any remote source? Kits run code in the sandbox and can open network access.",
  },
  {
    key: "kit.allowLocalKits",
    label: "Local kits",
    hint: "Kits from folders and ZIP files on this computer.",
    toggle: "Allow",
  },
  {
    key: "kit.requireSignature",
    label: "Signature",
    hint: "sbx then refuses every kit that no trusted signer has signed.",
    toggle: "Require",
    warn: (v) => !v && "Accept kits without a trusted signature?",
  },
  {
    key: "kit.trustedSigners",
    label: "Trusted signers",
    hint: (
      <>
        A JSON list of <code>{'{"key": "/path/cosign.pub"}'}</code> or <code>{'{"identity": "…", "issuer": "…"}'}</code>. Only
        used if a signature is required.
      </>
    ),
    rows: 4,
    show: (v) => JSON.stringify(v, null, 2),
    read: (text) => {
      try {
        return JSON.parse(text);
      } catch {
        throw new Error("Trusted signers: this is not valid JSON");
      }
    },
  },
  {
    key: "platform.images.registryMirror",
    label: "Registry mirror",
    hint: "Used instead of Docker Hub for images and kits, without https://. Empty means no mirror.",
    placeholder: "registry.example.com/docker-remote",
    show: (v) => String(v ?? ""),
    read: (text) => text.trim(),
  },
];

const words = (value: unknown) =>
  typeof value === "boolean"
    ? value ? "on" : "off"
    : value === "" || value == null || (Array.isArray(value) && !value.length)
      ? "empty"
      : Array.isArray(value) && value.every((v) => typeof v === "string")
        ? value.join(", ")
        : JSON.stringify(value);

function Setting({
  field,
  setting,
  busy,
  change,
}: {
  field: Field;
  setting: KitSetting;
  busy: boolean;
  change: (url: string, method: string, body?: unknown) => Promise<boolean>;
}) {
  const saved = field.show?.(setting.value) ?? "";
  const [text, setText] = useState(saved);
  const [error, setError] = useState("");
  const [ask, setAsk] = useState<{ text: string; confirm: string; run: () => Promise<unknown> }>();
  const url = `/kit-settings/${field.key}`;
  const id = `setting-${field.key.replace(/\W/g, "-")}`;
  const reset = () => change(url, "DELETE");
  const isDefault = setting.source === "default";
  function save(value: unknown) {
    setError("");
    // sbx has no value for "no mirror", only the default.
    const run = () => (value === "" ? reset() : change(url, "PUT", { value }));
    const warning = field.warn?.(value);
    if (warning) setAsk({ text: warning, confirm: "Change setting", run });
    else void run();
  }
  const input = {
    id,
    "aria-describedby": `${id}-hint`,
    spellCheck: false,
    value: text,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
  };
  return (
    <form
      className="sb-setting"
      onSubmit={(e) => {
        e.preventDefault();
        try {
          save(field.read!(text));
        } catch (e) {
          setError(message(e));
        }
      }}
    >
      <div>
        {field.toggle ? <h2>{field.label}</h2> : <label htmlFor={id}>{field.label}</label>}
        <small id={`${id}-hint`}>{field.hint}</small>
        <small className="mono">{field.key}</small>
      </div>
      <div>
        {field.toggle ? (
          <label className="sb-check">
            <input
              type="checkbox"
              aria-label={`${field.toggle}: ${field.label}`}
              aria-describedby={`${id}-hint`}
              checked={setting.value === true}
              disabled={busy}
              onChange={(e) => save(e.target.checked)}
            />
            {field.toggle}
          </label>
        ) : field.rows ? (
          <textarea rows={field.rows} {...input} />
        ) : (
          <input placeholder={field.placeholder} {...input} />
        )}
        {error && <p role="alert">{error}</p>}
        <div className="sb-inline">
          {!field.toggle && <button disabled={busy || text === saved}>Save</button>}
          {!isDefault && (
            <button
              type="button"
              className="plain"
              disabled={busy}
              onClick={() =>
                setAsk({
                  text: `Reset ${field.label} to the sbx default (${words(setting.default)})? Your value is lost.`,
                  confirm: "Reset",
                  run: reset,
                })
              }
            >
              Reset
            </button>
          )}
          <small>{isDefault ? "sbx default" : `Set by: ${setting.source}`}</small>
        </div>
      </div>
      {ask && (
        <Ask label={field.label} confirm={ask.confirm} danger busy={busy} onConfirm={ask.run} onClose={() => setAsk(undefined)}>
          {ask.text}
        </Ask>
      )}
    </form>
  );
}

export function SandboxKits({ onUse }: { onUse: (id: string) => void }) {
  const { data, error, busy, change } = useList<KitSetting[]>("/kit-settings");
  const [kit, setKit] = useState("");
  const [asking, setAsking] = useState(false);
  const sources = data?.find((s) => s.key === "kit.allowedSources")?.value;
  return (
    <>
      <PageHead title="Kits">
        Kits add tools to a sandbox or bring a whole agent. You choose them when you create a sandbox.
      </PageHead>
      {error && (
        <p className="sb-note" data-tone="bad" role="alert">
          {error}
        </p>
      )}
      <div className="sb-panel">
        <div className="sb-head">
          <h2>Kits from Agent Sandbox</h2>
          <p>sbx loads them from GitHub when you create a sandbox.</p>
          {!catalogAllowed(data) && !asking && (
            <p>
              Your sbx settings don&apos;t allow this source yet.{" "}
              <button type="button" className="link" onClick={() => setAsking(true)}>
                Allow {CATALOG_SOURCE}
              </button>
            </p>
          )}
          {asking && (
            <Ask
              label="Allow the source"
              confirm="Allow source"
              busy={busy}
              onConfirm={() =>
                change("/kit-settings/kit.allowedSources", "PUT", { value: [...(sources as string[]), CATALOG_SOURCE] })
              }
              onClose={() => setAsking(false)}
            >
              Add <code>{CATALOG_SOURCE}</code> to the allowed sources of sbx? Your other sources stay.
            </Ask>
          )}
        </div>
        <KitCatalog onUse={onUse} />
      </div>
      <div className="sb-panel sb-form">
        <div>
          <label htmlFor="kit-check">Check another kit</label>
          <small id="kit-check-hint">
            sbx loads the kit and shows what it would do. This can take a minute the first time. No sandbox is changed.
          </small>
          <input
            id="kit-check"
            aria-describedby="kit-check-hint"
            spellCheck={false}
            placeholder="docker.io/sbx/playwright:1.61.1"
            value={kit}
            onChange={(e) => setKit(e.target.value)}
          />
        </div>
        <KitCheck submit entries={kitLines(kit).map((line) => ({ kit: line }))} />
      </div>
      <div className="sb-panel">
        <div className="sb-head">
          <h2>Which kits sbx accepts</h2>
          <p>These are settings of sbx. They apply to every new sandbox, also from the command line.</p>
        </div>
        {!data && !error && <p className="sb-empty">Loading…</p>}
        {fields.map((field) => {
          const setting = data?.find((s) => s.key === field.key);
          return (
            setting && (
              <Setting key={field.key + JSON.stringify(setting.value)} field={field} setting={setting} busy={busy} change={change} />
            )
          );
        })}
      </div>
    </>
  );
}
