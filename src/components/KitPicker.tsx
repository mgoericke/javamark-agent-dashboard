"use client";

import { catalog, kitDocs, type ChosenKits } from "@/lib/sandbox-catalog";

/** The kits of javamark-agent-sandbox with a checkbox and their versions. */
export function KitPicker({ chosen, setChosen }: { chosen: ChosenKits; setChosen: (chosen: ChosenKits) => void }) {
  return (
    <ul className="sb-catalog">
      {catalog.map(({ id, label, adds, options }) => {
        const args = chosen[id];
        return (
          <li key={id} data-on={!!args}>
            <label className="sb-check">
              <input
                type="checkbox"
                checked={!!args}
                onChange={(e) => {
                  const next = { ...chosen };
                  if (e.target.checked) next[id] = {};
                  else delete next[id];
                  setChosen(next);
                }}
              />
              <span>
                {label}
                <small>{adds}</small>
                {Object.entries(args ?? {})
                  .filter(([arg]) => !options?.some((o) => o.arg === arg))
                  .map(([arg, value]) => (
                    <small key={arg}>
                      <code>
                        {arg}: {value}
                      </code>
                    </small>
                  ))}
              </span>
            </label>
            {options?.map(({ arg, label: name, values }) => (
              <select
                key={arg}
                aria-label={`${label}: ${name}`}
                disabled={!args}
                value={args?.[arg] ?? values[0]}
                onChange={(e) => {
                  const rest = { ...args };
                  delete rest[arg];
                  setChosen({ ...chosen, [id]: e.target.value === values[0] ? rest : { ...rest, [arg]: e.target.value } });
                }}
              >
                {values.map((v) => (
                  <option key={v} value={v}>
                    {v === "true" ? `with ${name}` : v === "false" ? `no ${name}` : `${name === "Version" ? "" : `${name} `}${v}`}
                  </option>
                ))}
              </select>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/** The same kits to read about, with a way into a new sandbox. */
export function KitCatalog({ onUse }: { onUse: (id: string) => void }) {
  return (
    <ul className="sb-catalog">
      {catalog.map(({ id, label, adds }) => (
        <li key={id}>
          <span>
            <strong>{label}</strong>
            <small>{adds}</small>
          </span>
          <a href={kitDocs(id)} target="_blank" rel="noopener noreferrer" aria-label={`About the ${label} kit`}>
            Details ↗
          </a>
          <button aria-label={`New sandbox with ${label}`} onClick={() => onUse(id)}>
            Use in a new sandbox
          </button>
        </li>
      ))}
    </ul>
  );
}
