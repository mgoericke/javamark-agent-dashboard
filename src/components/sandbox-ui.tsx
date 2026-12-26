"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { api, message } from "./sandbox-api";

/** Loads data from the sandbox API and reloads it after each change. */
export function useList<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await api<T>(path);
      if (request !== latest.current) return;
      setData(next);
      setError("");
    } catch (e) {
      if (request === latest.current) setError(message(e));
    }
  }, [path]);
  useEffect(() => {
    const requests = latest;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the response
    void reload();
    return () => {
      requests.current++;
    };
  }, [reload]);
  /** True if the change worked. */
  async function change(url: string, method: string, body?: unknown) {
    setBusy(true);
    let failure = "";
    try {
      await api(url, method, body);
    } catch (e) {
      failure = message(e);
    }
    await reload();
    if (failure) setError(failure);
    setBusy(false);
    return !failure;
  }
  return { data, error, busy, reload, change };
}

export function PageHead({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="sb-title">
      <div>
        {/* PlatformShell focuses this heading when the panel opens. */}
        <h1 id="panel-title" tabIndex={-1}>
          {title}
        </h1>
        <p>{children}</p>
      </div>
      {action}
    </div>
  );
}

export function Pill({ tone, children }: { tone?: "ok" | "warn" | "bad"; children: ReactNode }) {
  return (
    <span className="sb-pill" data-tone={tone}>
      {children}
    </span>
  );
}

/** Asks before something happens. */
export function Ask({
  label,
  confirm,
  danger,
  busy,
  onConfirm,
  onClose,
  children,
}: {
  label: string;
  confirm: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
  children: ReactNode;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    cancel.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <div
      className="sb-ask"
      role="group"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <p>{children}</p>
      <div className="sb-inline">
        <button
          type="button"
          className={danger ? "danger" : "primary"}
          disabled={busy}
          onClick={async () => {
            await onConfirm();
            onClose();
          }}
        >
          {confirm}
        </button>
        <button type="button" ref={cancel} onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** The same as a table row below the one it belongs to. */
export function AskRow({ columns, ...ask }: { columns: number } & ComponentProps<typeof Ask>) {
  return (
    <tr className="sb-more">
      <td colSpan={columns}>
        <Ask {...ask} />
      </td>
    </tr>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState("Copy");
  return (
    <button
      type="button"
      aria-label={`${state === "Copy" ? "Copy command" : state}: ${label}`}
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => setState("Copied"),
          () => setState("Select and copy"),
        )
      }
      onBlur={() => setState("Copy")}
    >
      {state}
    </button>
  );
}

/** A command to run in the user's own terminal. */
export function Command({ label, command }: { label: string; command: string }) {
  return (
    <div className="sb-inline sb-command">
      <code>{command}</code>
      <CopyButton text={command} label={label} />
    </div>
  );
}
