"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { sessionHref } from "@/lib/projects";

/** J / K move to the next / previous session in the sidebar. */
export function SessionHotkeys({ ids, selectedId, project, environment }: { ids: string[]; selectedId?: string; project?: string; environment?: string }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const dir = e.key === "j" ? 1 : e.key === "k" ? -1 : 0;
      if (!dir || !ids.length) return;
      const i = Math.max(0, ids.indexOf(selectedId ?? ""));
      const next = ids[Math.min(ids.length - 1, Math.max(0, i + dir))];
      if (next && next !== selectedId) {
        e.preventDefault();
        router.push(sessionHref(next, project, environment));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ids, selectedId, project, environment, router]);
  return null;
}
