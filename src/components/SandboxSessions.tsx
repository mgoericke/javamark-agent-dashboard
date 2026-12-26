"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { sessionHref, ALL_PROJECTS } from "@/lib/projects";
import type { SandboxStatus } from "@/lib/sandbox-status";

export function SandboxSessions({ onSessions }: { onSessions: () => void }) {
  const [snapshot, setSnapshot] = useState<SandboxStatus>();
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
  const status = snapshot?.state;
  return (
    <div className="sandbox-sessions">
      <div className="integration-heading">
        <h2>Claude Code sessions</h2>
        <Link
          prefetch={false}
          onNavigate={onSessions}
          href={sessionHref(undefined, ALL_PROJECTS, "host")}
        >
          Host
        </Link>
        <Link
          prefetch={false}
          onNavigate={onSessions}
          href={sessionHref(undefined, ALL_PROJECTS)}
        >
          All environments
        </Link>
      </div>
      <div role="status">
        {(!snapshot || status === "starting") && <p>Looking for sandboxes…</p>}
        {status === "off" && (
          <p>
            Discovery is off. Start the dashboard with{" "}
            <code>--auto-sandboxes</code> to follow running Claude sandboxes or{" "}
            <code>--sandbox NAME</code> to follow one.
          </p>
        )}
        {status === "unavailable" && (
          <p>
            Discovery unavailable. Check sbx and the dashboard terminal.
            Retrying automatically.
          </p>
        )}
        {status === "ready" && (
          <p>
            {snapshot?.auto
              ? "Following all running Claude sandboxes"
              : "Following selected Claude sandboxes"}{" "}
            · Updates automatically
          </p>
        )}
        {status === "ready" && !snapshot?.rows.length && (
          <p>No running Claude sandbox found. Start one to see it here.</p>
        )}
      </div>
      {snapshot &&
        status !== "starting" &&
        snapshot.rows.map((row) => {
          const online = status === "ready" && row.state === "online";
          const label =
            status === "unavailable"
              ? "Unavailable"
              : row.state === "failed"
                ? "Read failed"
                : online
                  ? "Online"
                  : "Offline";
          return (
            <div className="integration-row" key={row.name}>
              <div>
                <strong>{row.name}</strong>
                <div className="integration-note">
                  {row.count}{" "}
                  {row.count === 1
                    ? "session transcript"
                    : "session transcripts"}
                  {!online && row.count > 0 && " · Last snapshot"}
                  {online && row.limited && " · Import limit reached"}
                </div>
              </div>
              <span data-ok={online}>{label}</span>
              <Link
                prefetch={false}
                onNavigate={onSessions}
                aria-label={"View sessions for " + row.name}
                href={sessionHref(undefined, ALL_PROJECTS, "sbx:" + row.name)}
              >
                View sessions →
              </Link>
            </div>
          );
        })}
      <details>
        <summary>What is copied to this host?</summary>
        <p>
          Only follow trusted sandboxes. The dashboard keeps unmasked copies of
          main Claude Code transcripts in a private temporary directory until
          normal shutdown. A forced quit can leave files behind.
        </p>
        <p>
          Up to 100 recent transcripts per sandbox, 32 MiB per file and 128 MiB
          total per sandbox. Separate subagent files, live hooks and other
          providers inside sandboxes are excluded.
        </p>
      </details>
    </div>
  );
}
