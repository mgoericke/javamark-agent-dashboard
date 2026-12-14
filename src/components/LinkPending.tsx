"use client";

import { useLinkStatus } from "next/link";

/**
 * Shown inside a sidebar link while its session loads: a spinner on the entry and,
 * via the `session-pending` class (see globals.css), a dimmed main area with a
 * progress bar, so a click on a large session never looks ignored.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span className="session-pending flex shrink-0 items-center gap-1 text-[10px] text-violet-300" role="status">
      <span className="h-3 w-3 animate-spin rounded-full border-2 border-violet-300/30 border-t-violet-300" aria-hidden />
      loading
    </span>
  );
}
