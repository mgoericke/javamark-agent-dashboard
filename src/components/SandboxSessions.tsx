"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { sessionHref, ALL_PROJECTS } from "@/lib/projects";
import type { SandboxStatus } from "@/lib/sandbox-status";
import { remember, remembered } from "./sandbox-ui";

/** Which sandboxes the dashboard follows, and how many sessions it has of each. */
export function useSandboxSessions() {
  const [snapshot, setSnapshot] = useState(() => remembered<SandboxStatus>("sessions"));
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    let off = false;
    async function update() {
      if (pending || off || document.hidden) return;
      clearTimeout(timer);
      pending = true;
      try {
        const response = await fetch("/api/sandboxes", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw Error();
        const data: SandboxStatus = await response.json();
        if (controller.signal.aborted) return;
        setSnapshot((previous) =>
          data.state === "unavailable" && !data.rows.length && previous
            ? { ...previous, state: "unavailable" }
            : data,
        );
        off = data.state === "off";
      } catch {
        if (controller.signal.aborted) return;
        setSnapshot((previous) => ({
          state: "unavailable",
          auto: previous?.auto ?? false,
          rows: previous?.rows ?? [],
        }));
      } finally {
        pending = false;
      }
      if (!off) timer = setTimeout(update, 5000);
    }
    document.addEventListener("visibilitychange", update);
    void update();
    return () => {
      document.removeEventListener("visibilitychange", update);
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (snapshot) remember("sessions", snapshot);
  }, [snapshot]);
  return snapshot;
}

function summary(snapshot?: SandboxStatus) {
  if (!snapshot || snapshot.state === "starting") return "Looking for sandboxes…";
  if (snapshot.state === "unavailable")
    return "Discovery unavailable. Check sbx and the dashboard terminal. Retrying automatically.";
  if (snapshot.state === "off") return "Off. Restart the dashboard to turn it on.";
  if (!snapshot.rows.length) return "No running Claude sandbox found. Start one to see its sessions.";
  return snapshot.auto ? "Following all running Claude sandboxes." : "Following selected Claude sandboxes.";
}

export function SessionDiscovery({
  snapshot,
  known,
  onSessions,
}: {
  snapshot?: SandboxStatus;
  /** Sandboxes that already have a row with their sessions. */
  known: string[];
  onSessions: () => void;
}) {
  const rows = snapshot && snapshot.state !== "starting" ? snapshot.rows : [];
  const gone = rows.filter((r) => r.count > 0 && !known.includes(r.name));
  const failed = rows.filter((r) => r.state === "failed");
  const limited = rows.filter((r) => r.limited);
  const link = (label: string, environment?: string) => (
    <Link
      key={label}
      prefetch={false}
      onNavigate={onSessions}
      href={sessionHref(undefined, ALL_PROJECTS, environment)}
    >
      {label}
    </Link>
  );
  return (
    <details className="sb-panel sb-details">
      <summary>
        Claude Code sessions in sandboxes <span role="status">{summary(snapshot)}</span>
      </summary>
      {snapshot?.state === "off" && (
        <p>
          Start the dashboard with <code>--auto-sandboxes</code> to follow running Claude sandboxes, or with{" "}
          <code>--sandbox NAME</code> to follow one.
        </p>
      )}
      {failed.length > 0 && <p>Could not read: {failed.map((r) => r.name).join(", ")}. The last snapshot stays available.</p>}
      {limited.length > 0 && <p>Import limit reached: {limited.map((r) => r.name).join(", ")}.</p>}
      <p className="sb-links">
        {link("Sessions of all environments")}
        {link("Host only", "host")}
        {gone.map((r) => link(`${r.name} (last snapshot)`, "sbx:" + r.name))}
      </p>
      <p>
        Only follow trusted sandboxes. The dashboard keeps unmasked copies of main Claude Code transcripts in a private
        temporary directory until normal shutdown. A forced quit can leave files behind.
      </p>
      <p>
        Up to 100 recent transcripts per sandbox, 32 MiB per file and 128 MiB total per sandbox. Separate subagent files,
        live hooks and other providers inside sandboxes are excluded.
      </p>
    </details>
  );
}
