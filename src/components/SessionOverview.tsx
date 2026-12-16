import type { SessionSummary } from "@/lib/schema";
import { formatDuration, formatTokens, freshTokens, groupFiles, shortPath, toolErrorCount, toolInputSummary, toolName } from "@/lib/format";
import { IDLE_MIN_MS, type SessionInsights } from "@/lib/insights";
import { PathText, ToolName } from "./Names";
import { EndBadge } from "./SessionEnd";
import { TestStatusPill } from "./TestRuns";

function Stat({
  label,
  value,
  hint,
  tone,
  href,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "error";
  href?: string;
}) {
  const body = (
    <>
      <div className="text-xs text-zinc-400">{label}</div>
      <div className={`mt-0.5 whitespace-nowrap font-mono text-xl ${tone === "error" ? "text-red-300" : "text-zinc-50"}`}>
        {value}
      </div>
      {hint && <div className="mt-0.5 text-xs text-zinc-400">{hint}</div>}
    </>
  );
  const cls = `block rounded-lg px-3 py-2 ${tone === "error" ? "bg-red-500/10 ring-1 ring-red-500/30" : "bg-zinc-900/60"}`;
  return href ? (
    <a href={href} className={`${cls} hover:ring-red-400/70`}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
      <h3 className="mb-3 text-sm font-semibold text-zinc-200">{title}</h3>
      {children}
    </section>
  );
}

function Bar({ label, value, max, color, hint }: { label: string; value: number; max: number; color: string; hint: string }) {
  return (
    <div className="grid grid-cols-[6.5rem_1fr_4rem] items-center gap-3 text-sm">
      <span className="text-zinc-300" title={hint}>
        {label}
      </span>
      <div className="h-2 rounded-full bg-zinc-800" title={`${label}: ${value.toLocaleString("en-US")}`}>
        <div className={`h-2 rounded-full ${color}`} style={{ width: `${max && value ? Math.max(1, (value / max) * 100) : 0}%` }} />
      </div>
      <span className="text-right font-mono text-xs text-zinc-300">{formatTokens(value)}</span>
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Agent Health: possible loops, idle time and how the session ended. */
function Health({ insights, cwd }: { insights: SessionInsights; cwd?: string }) {
  const { loops, gaps, end, idleMs, tests } = insights;
  const red = tests.runs.filter((r) => r.status === "fail").length;
  const idle = gaps.filter((g) => g.kind !== "tool");
  const slow = gaps.filter((g) => g.kind === "tool");
  return (
    <Panel title="Agent Health">
      <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-2 text-sm">
        <dt className="text-zinc-400">Ended</dt>
        <dd>
          <EndBadge end={end} withDetail />
        </dd>
        <dt className="text-zinc-400">Tests</dt>
        <dd className="min-w-0 text-zinc-300">
          {tests.runs.length === 0 ? (
            <span>No test run detected</span>
          ) : (
            <>
              <a href="#timeline-tests" className="underline decoration-zinc-600 underline-offset-4 hover:decoration-zinc-300">
                <span className="font-semibold text-zinc-50">{plural(tests.runs.length, "run")}</span>
                {red > 0 && <span className="text-red-300"> · {red} red</span>}
              </a>
              {tests.last && (
                <div className="mt-1 flex min-w-0 items-center gap-2 text-xs">
                  <span className="shrink-0 text-zinc-400">last</span>
                  <TestStatusPill run={tests.last} />
                  <span className="truncate font-mono text-zinc-400" title={tests.last.command}>
                    {tests.last.runner}
                  </span>
                </div>
              )}
            </>
          )}
          {tests.warnings.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-xs">
              {tests.warnings.slice(0, 4).map((w) => (
                <li key={`${w.kind}-${w.eventId}`} className="text-red-300" title={w.detail}>
                  <a href={`#ev-${w.eventId}`} className="hover:underline">
                    ⚠ {w.label}
                  </a>
                </li>
              ))}
              {tests.warnings.length > 4 && <li className="text-zinc-500">+{tests.warnings.length - 4} more</li>}
            </ul>
          )}
        </dd>
        <dt className="text-zinc-400">Possible loops</dt>
        <dd className="min-w-0">
          {loops.length === 0 ? (
            <span className="text-zinc-300">None detected</span>
          ) : (
            <>
              <a href="#timeline-loops" className="font-semibold text-orange-300 underline decoration-orange-500/40 underline-offset-4 hover:decoration-orange-300">
                {plural(loops.length, "possible loop")}
              </a>
              <ul className="mt-1 space-y-0.5 font-mono text-xs">
                {loops.slice(0, 5).map((l) => (
                  <li key={l.id} className="flex min-w-0 gap-2" title={JSON.stringify(l.input)}>
                    <span className="shrink-0 text-orange-300">{l.count}×</span>
                    <ToolName raw={l.tool} className="shrink-0 text-amber-200" />
                    <span className="truncate text-zinc-400">{shortPath(toolInputSummary(l.input), cwd)}</span>
                  </li>
                ))}
                {loops.length > 5 && <li className="text-zinc-500">+{loops.length - 5} more</li>}
              </ul>
            </>
          )}
        </dd>
        <dt className="text-zinc-400">Idle</dt>
        <dd className="text-zinc-300">
          {idle.length === 0 ? (
            <>No pause over {formatDuration(IDLE_MIN_MS)}</>
          ) : (
            <a href="#timeline-idle" className="underline decoration-zinc-600 underline-offset-4 hover:decoration-zinc-300">
              <span className="font-semibold text-zinc-50">{formatDuration(idleMs)}</span> in {plural(idle.length, "pause")}
            </a>
          )}
          {slow.length > 0 && <span className="text-zinc-400"> · {plural(slow.length, "long-running tool call")}</span>}
        </dd>
      </dl>
      <p className="mt-3 text-xs text-zinc-400">
        A loop is the same tool called with the same input, with no file change in between. Test runs are shell commands like npm
        test, pytest, mvn test or go test; red/green comes from the exit code and the runner&apos;s summary. Heuristics, so check
        the timeline.
      </p>
    </Panel>
  );
}

export function SessionOverview({ s, insights }: { s: SessionSummary; insights?: SessionInsights }) {
  const tools = Object.entries(s.toolUsage).sort((a, b) => b[1].count - a[1].count);
  const maxTool = Math.max(1, ...tools.map(([, t]) => t.count));
  const errors = toolErrorCount(s.toolUsage);
  const models = Object.entries(s.tokensByModel);
  const maxTok = Math.max(s.tokens.input, s.tokens.output, s.tokens.cacheCreation, s.tokens.cacheRead);

  return (
    <section className="@container space-y-4" aria-labelledby="ledger-title">
      <h3 id="ledger-title" className="text-sm font-semibold text-zinc-200">
        Agent Ledger
      </h3>
      <p className="text-base text-zinc-300">
        <span className="font-semibold text-zinc-50">{plural(s.toolCallCount, "tool call")}</span>
        {errors > 0 ? (
          <>
            ,{" "}
            <a
              href="#timeline-errors"
              className="font-semibold text-red-300 underline decoration-red-500/40 underline-offset-4 hover:decoration-red-300"
            >
              {errors} failed
            </a>
          </>
        ) : (
          ", none failed"
        )}
        , <span className="font-semibold text-zinc-50">{plural(s.filesChanged.length, "file")}</span> changed
        {s.subagentCount > 0 && <>, {plural(s.subagentCount, "subagent")}</>} in{" "}
        <span className="font-semibold text-zinc-50">{formatDuration(s.activeDurationMs ?? s.durationMs)}</span>
        {s.activeDurationMs !== undefined && <span className="text-zinc-400"> of active work</span>}.
      </p>
      <div className="grid grid-cols-2 gap-2 @xl:grid-cols-3 @4xl:grid-cols-5">
        <Stat label="Prompts" value={String(s.userPromptCount)} hint={plural(s.assistantMessageCount, "reply", "replies")} />
        <Stat label="Tool calls" value={String(s.toolCallCount)} hint={plural(tools.length, "distinct tool")} />
        <Stat
          label="Failed calls"
          value={String(errors)}
          hint={s.toolCallCount ? `${((errors / s.toolCallCount) * 100).toFixed(errors ? 1 : 0)} % of calls` : undefined}
          tone={errors ? "error" : undefined}
          href={errors ? "#timeline-errors" : undefined}
        />
        <Stat
          label="Fresh tokens"
          value={formatTokens(freshTokens(s.tokens))}
          hint={`+${formatTokens(s.tokens.cacheRead)} read from cache`}
        />
        <Stat
          label="Duration"
          value={formatDuration(s.durationMs)}
          hint={
            s.costUsd !== undefined
              ? `$${s.costUsd.toFixed(2)} reported cost`
              : s.activeDurationMs
                ? `${formatDuration(s.activeDurationMs)} active`
                : undefined
          }
        />
      </div>

      <div className="grid gap-4 @4xl:grid-cols-2 @[90rem]:grid-cols-3">
        {insights && <Health insights={insights} cwd={s.cwd} />}
        <Panel title="Tokens">
          <div className="space-y-2">
            <Bar label="Input" value={s.tokens.input} max={maxTok} color="bg-emerald-500" hint="New input tokens" />
            <Bar label="Output" value={s.tokens.output} max={maxTok} color="bg-amber-500" hint="Generated tokens" />
            <Bar label="Cache write" value={s.tokens.cacheCreation} max={maxTok} color="bg-indigo-500" hint="Written to the prompt cache" />
            <Bar label="Cache read" value={s.tokens.cacheRead} max={maxTok} color="bg-sky-500" hint="Re-read from the prompt cache" />
          </div>
          <p className="mt-3 text-xs text-zinc-400">
            Each request re-reads the conversation from the prompt cache, so cache reads dwarf everything else.
          </p>
          {models.length > 1 && (
            <table className="mt-4 w-full text-sm">
              <thead className="text-left text-xs text-zinc-400">
                <tr>
                  <th className="font-normal">Model</th>
                  <th className="text-right font-normal">Input</th>
                  <th className="text-right font-normal">Output</th>
                  <th className="text-right font-normal">Cache</th>
                </tr>
              </thead>
              <tbody className="font-mono text-zinc-300">
                {models.map(([model, u]) => (
                  <tr key={model} className="border-t border-zinc-800">
                    <td className="py-1.5 text-zinc-200">{model}</td>
                    <td className="text-right">{formatTokens(u.input)}</td>
                    <td className="text-right">{formatTokens(u.output)}</td>
                    <td className="text-right">{formatTokens(u.cacheRead + u.cacheCreation)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Tool usage">
          <div className="space-y-1.5">
            {tools.map(([name, t]) => (
              <div key={name} className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_auto] items-center gap-3 text-sm">
                <div className="min-w-0 font-mono text-xs" title={name}>
                  <div className="truncate text-zinc-300">{toolName(name).name}</div>
                  {toolName(name).server && <div className="truncate text-[10px] text-zinc-400">{toolName(name).server}</div>}
                </div>
                <div className="h-2 rounded-full bg-zinc-800">
                  <div className="h-2 rounded-full bg-amber-500/80" style={{ width: `${(t.count / maxTool) * 100}%` }} />
                </div>
                <span className="w-40 whitespace-nowrap text-right font-mono text-xs text-zinc-300">
                  {t.count}× {t.errors > 0 && <span className="text-red-300">{t.errors} failed </span>}
                  <span className="text-zinc-400">{formatDuration(t.totalDurationMs)}</span>
                </span>
              </div>
            ))}
            {tools.length === 0 && <p className="text-sm text-zinc-400">No tool calls.</p>}
          </div>
        </Panel>

      {s.filesChanged.length > 0 && (
        <Panel title={`Changed files (${s.filesChanged.length})`}>
          <div className="space-y-4">
            {groupFiles(s.filesChanged, s.cwd).map(({ root, dirs }) => (
              <div key={root ?? ""}>
                {root && <PathText path={`${root}/`} className="mb-2 block border-b border-zinc-800 pb-1 font-mono text-xs text-zinc-300" />}
                <div className="grid gap-3 @2xl:grid-cols-2 @[90rem]:grid-cols-1">
                  {dirs.map(([dir, files]) => (
                    <div key={dir} className="min-w-0">
                      <PathText path={`${dir}/`} className="block font-mono text-xs text-zinc-400" />
                      <ul className="mt-0.5 font-mono text-xs text-emerald-300">
                        {files.map((f) => (
                          <li key={f.full} className="truncate pl-3" title={shortPath(f.full, s.cwd)}>
                            {f.name}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Panel>
      )}
      </div>
    </section>
  );
}
