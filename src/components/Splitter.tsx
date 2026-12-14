"use client";

import { useCallback, useRef, useSyncExternalStore } from "react";

/** A number remembered in localStorage (per browser). */
export function useStoredNumber(key: string, fallback: number, min: number, max: number) {
  const clamp = useCallback((v: number) => Math.min(max, Math.max(min, v)), [min, max]);
  const value = useSyncExternalStore(
    (notify) => {
      const on = (e: Event) => (e as CustomEvent).detail === key && notify();
      window.addEventListener("stored-number", on);
      return () => window.removeEventListener("stored-number", on);
    },
    () => {
      const v = Number(localStorage.getItem(key));
      return localStorage.getItem(key) !== null && Number.isFinite(v) ? clamp(v) : fallback;
    },
    () => fallback,
  );
  const set = useCallback(
    (v: number | null) => {
      if (v === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(clamp(v)));
      window.dispatchEvent(new CustomEvent("stored-number", { detail: key }));
    },
    [key, clamp],
  );
  return [value, set] as const;
}

/**
 * Vertical drag handle (role=separator). Drag, arrow keys (Shift = bigger steps),
 * Home/End for min/max, double click or Enter to reset.
 * `toValue` converts a horizontal pointer delta (px) into the new value.
 */
export function Splitter({
  label,
  value,
  min,
  max,
  step,
  onChange,
  onReset,
  toValue,
  invert = false,
  className = "",
  valueText,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  onReset: () => void;
  toValue: (start: number, dx: number) => number;
  /** Dragging/arrowing left grows the value (a handle on the left edge of a right sidebar). */
  invert?: boolean;
  className?: string;
  valueText?: string;
}) {
  const drag = useRef<{ x: number; start: number } | null>(null);
  const dir = invert ? -1 : 1;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value * 100) / 100}
      aria-valuetext={valueText}
      tabIndex={0}
      title={`${label}: drag, or use ←/→ · double-click to reset`}
      className={`group touch-none select-none outline-none ${className}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, start: value };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        onChange(toValue(drag.current.start, (e.clientX - drag.current.x) * dir));
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const s = e.shiftKey ? step * 4 : step;
        if (e.key === "ArrowLeft") onChange(value - s * dir);
        else if (e.key === "ArrowRight") onChange(value + s * dir);
        else if (e.key === "Home") onChange(invert ? max : min);
        else if (e.key === "End") onChange(invert ? min : max);
        else if (e.key === "Enter") onReset();
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="mx-auto h-full w-px bg-zinc-800 transition-colors group-hover:w-0.5 group-hover:bg-violet-400/70 group-focus-visible:w-0.5 group-focus-visible:bg-violet-400" />
    </div>
  );
}
