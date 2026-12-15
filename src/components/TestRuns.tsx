import type { TestInsights, TestRun, TestWarning } from "@/lib/test-runs";

/** "12 passed" / "2 failed · 10 passed", when the runner printed counts. */
export function testCounts(r: TestRun): string | undefined {
  const parts: string[] = [];
  if (r.failed) parts.push(`${r.failed} failed`);
  if (r.passed !== undefined) parts.push(`${r.passed} passed`);
  return parts.length ? parts.join(" · ") : undefined;
}

/** Red/green marker of one test run. */
export function TestStatusPill({ run, withCounts = true }: { run: TestRun; withCounts?: boolean }) {
  const counts = withCounts ? testCounts(run) : undefined;
  if (run.status === "running") {
    return <span className="rounded bg-zinc-700/50 px-1.5 py-0.5 text-zinc-200">● running</span>;
  }
  if (run.status === "unknown") {
    return (
      <span
        className="inline-flex items-center gap-1 rounded bg-zinc-700/40 px-1.5 py-0.5 font-medium text-zinc-300 ring-1 ring-zinc-600"
        title="Exit code 0, but the output has no test summary, so the result is unknown"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-zinc-400" aria-hidden />
        no result
      </span>
    );
  }
  const pass = run.status === "pass";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ring-1 ${
        pass ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : "bg-red-500/15 text-red-300 ring-red-500/30"
      }`}
      title={`Test run (${run.runner}) ${pass ? "passed" : "failed"}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${pass ? "bg-emerald-400" : "bg-red-400"}`} aria-hidden />
      {pass ? "green" : "red"}
      {counts && <span className="font-normal opacity-80">· {counts}</span>}
    </span>
  );
}

/** Header badge: test warnings first, otherwise the last run's color. */
export function TestBadge({ tests }: { tests: TestInsights }) {
  if (tests.warnings.length > 0) {
    return (
      <a
        href="#timeline-tests"
        className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-medium text-red-300 ring-1 ring-red-500/30 hover:ring-red-400/70"
        title={tests.warnings.map((w) => w.label).join("\n")}
      >
        ⚠ {tests.warnings.length} test warning{tests.warnings.length === 1 ? "" : "s"}
      </a>
    );
  }
  if (!tests.last || tests.last.status === "unknown" || tests.last.status === "running") return null;
  const pass = tests.last.status === "pass";
  return (
    <a
      href="#timeline-tests"
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ring-1 ${
        pass ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : "bg-red-500/15 text-red-300 ring-red-500/30"
      }`}
      title={`Last test run: ${tests.last.command}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${pass ? "bg-emerald-400" : "bg-red-400"}`} aria-hidden />
      tests {pass ? "green" : "red"}
    </a>
  );
}

/** Timeline row for a test warning, right after the event it is about. */
export function TestWarningRow({ warning }: { warning: TestWarning }) {
  return (
    <li data-row data-test className="relative py-1.5">
      <span className="absolute -left-[28px] top-1/2 h-2 w-2 -translate-y-1/2 rounded-full bg-red-400 ring-4 ring-zinc-950" />
      <div className="rounded-md border border-red-500/40 bg-red-950/30 px-2.5 py-1.5 text-xs text-red-200">
        <div className="flex items-center gap-2 font-semibold">
          <span aria-hidden>⚠</span>
          {warning.label}
          {warning.runEventId && (
            <a href={`#ev-${warning.runEventId}`} className="ml-auto font-normal text-red-300 underline decoration-red-500/40 underline-offset-2 hover:decoration-red-300">
              go to test run
            </a>
          )}
        </div>
        <div className="mt-0.5 text-red-200/80">{warning.detail}</div>
      </div>
    </li>
  );
}
