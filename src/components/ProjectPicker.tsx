"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ALL_PROJECTS, sessionHref, type ProjectInfo } from "@/lib/projects";

const STORE_KEY = "agent-dashboard.project";

type Option = { key: string | undefined; name: string; path?: string; count: number; live?: boolean };

/**
 * Searchable project filter at the top of the sidebar. The choice lives in the URL
 * (?project=) and is remembered per browser; `--project` sets the server default.
 */
export function ProjectPicker({
  projects,
  total,
  matching,
  current,
  fromUrl,
  serverDefault,
}: {
  projects: ProjectInfo[];
  total: number;
  /** Sessions matching the current filter. */
  matching: number;
  current?: string;
  fromUrl: boolean;
  serverDefault: boolean;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  // No filter in the URL and none from --project: restore the last choice of this browser.
  useEffect(() => {
    if (fromUrl || serverDefault) return;
    const stored = localStorage.getItem(STORE_KEY);
    if (!stored || stored === ALL_PROJECTS || !projects.some((p) => p.key === stored)) return;
    router.replace(sessionHref(params.get("s") ?? undefined, stored, params.get("env")), { scroll: false });
  }, [fromUrl, serverDefault, projects, params, router]);

  const options: Option[] = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all: Option = { key: undefined, name: "All projects", count: total };
    const list = projects.filter((p) => !q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q));
    return [...(!q || "all projects".includes(q) ? [all] : []), ...list];
  }, [projects, query, total]);

  const selected = current ? projects.find((p) => p.key === current) : undefined;
  const label = current ? (selected?.name ?? current) : "All projects";
  const count = matching;

  const choose = (key: string | undefined) => {
    localStorage.setItem(STORE_KEY, key ?? ALL_PROJECTS);
    setOpen(false);
    setQuery("");
    router.push(sessionHref(undefined, key ?? (serverDefault ? ALL_PROJECTS : undefined), params.get("env")), { scroll: false });
  };

  const openList = () => {
    setOpen(true);
    setActive(Math.max(0, options.findIndex((o) => o.key === current)));
  };
  // Focus the search field as soon as the list opens, so typing goes straight into it.
  useLayoutEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const optionId = (i: number) => `${listId}-${i}`;

  return (
    <div
      ref={boxRef}
      className="relative px-2 pt-2"
      onBlur={(e) => {
        if (!boxRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            openList();
          }
        }}
        className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-left text-sm hover:border-zinc-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-400"
        title={selected?.path ?? (current ? current : "Sessions of every project")}
      >
        <span className="text-xs text-zinc-400">Project</span>
        <span className="min-w-0 flex-1 truncate font-medium text-zinc-100">{label}</span>
        <span className="font-mono text-xs text-zinc-400">{count}</span>
        <span aria-hidden className="text-zinc-500">
          ▾
        </span>
      </button>
      {open && (
        <div className="absolute inset-x-2 top-full z-30 mt-1 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950 shadow-2xl">
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={options[active] ? optionId(active) : undefined}
            aria-label="Filter projects"
            placeholder="Search projects…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setActive((i) => Math.min(options.length - 1, i + 1));
              else if (e.key === "ArrowUp") setActive((i) => Math.max(0, i - 1));
              else if (e.key === "Enter" && options[active]) choose(options[active].key);
              else if (e.key === "Escape") {
                setOpen(false);
                boxRef.current?.querySelector("button")?.focus();
              }
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
            className="w-full border-b border-zinc-800 bg-transparent px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-500"
          />
          <ul id={listId} role="listbox" aria-label="Projects" className="max-h-[50vh] overflow-y-auto py-1">
            {options.map((o, i) => (
              <li
                key={o.key ?? ALL_PROJECTS}
                id={optionId(i)}
                role="option"
                aria-selected={o.key === current}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o.key)}
                onMouseEnter={() => setActive(i)}
                className={`cursor-pointer px-3 py-1.5 ${i === active ? "bg-zinc-800/80" : ""}`}
              >
                <div className="flex items-center gap-2 text-sm">
                  <span className={`min-w-0 flex-1 truncate ${o.key === current ? "font-semibold text-violet-200" : "text-zinc-100"}`}>
                    {o.name}
                  </span>
                  {o.live && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="Live session" />}
                  <span className="font-mono text-xs text-zinc-400">{o.count}</span>
                </div>
                {o.path && <div className="truncate font-mono text-[11px] text-zinc-400">{o.path}</div>}
              </li>
            ))}
            {options.length === 0 && <li className="px-3 py-2 text-sm text-zinc-400">No project matches.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

export function EnvironmentPicker({ options, current }: {
  options: { value: string; label: string; count: number }[];
  current?: string;
}) {
  const router = useRouter();
  const params = useSearchParams();
  return (
    <label className="mx-2 mt-2 flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-xs text-zinc-400">
      Environment
      <select aria-label="Environment" value={current ?? ""}
        className="min-w-0 flex-1 truncate bg-zinc-900 text-sm font-medium text-zinc-100 focus-visible:outline-violet-400"
        onChange={e => router.push(sessionHref(undefined, params.get("project") ?? undefined, e.target.value), { scroll: false })}>
        {options.map(o => <option key={o.value} value={o.value}>{o.label} · {o.count}</option>)}
      </select>
    </label>
  );
}
