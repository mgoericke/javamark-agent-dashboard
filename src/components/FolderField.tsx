"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { FolderList } from "@/lib/sandbox-manager";
import { api, message } from "./sandbox-api";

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

/** A folder below the home directory, typed or picked. */
export function FolderField({
  id,
  label = "Project folder",
  hint,
  required,
  value,
  onChange,
  note,
  children,
}: {
  id: string;
  label?: string;
  hint: string;
  required?: boolean;
  value: string;
  onChange: (path: string) => void;
  /** Appears later, so its line is reserved. */
  note?: ReactNode;
  /** More buttons next to Browse. */
  children?: ReactNode;
}) {
  const [browsing, setBrowsing] = useState(false);
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <small id={`${id}-hint`}>{hint}</small>
      <div className="sb-inline">
        <input
          id={id}
          aria-describedby={`${id}-hint`}
          required={required}
          spellCheck={false}
          placeholder="~/projects/…"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" className="sb-browse" aria-expanded={browsing} onClick={() => setBrowsing(!browsing)}>
          {browsing ? "Close" : "Browse"}
        </button>
        {children}
      </div>
      {note !== undefined && (
        <p className="sb-reserve" role="status">
          {note}
        </p>
      )}
      {browsing && <FolderPicker start={value || "~"} onPick={onChange} />}
    </div>
  );
}
