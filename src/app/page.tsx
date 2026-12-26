import { ModelTrail } from "@/components/ModelTrail";
import { modelTrail } from "@/lib/model-trail";
import Link from "next/link";
import { Suspense } from "react";
import { limits } from "@/lib/limits";
import { buildInfo } from "@/lib/build-info";
import { getSession } from "@/lib/claude/store";
import { defaultProject, sessionsFor } from "@/lib/claude/project-filter";
import { EnvironmentPicker, ProjectPicker } from "@/components/ProjectPicker";
import { agentLabel, formatDate, projectName } from "@/lib/format";
import { SessionList } from "@/components/SessionList";
import { SessionOverview } from "@/components/SessionOverview";
import { Timeline } from "@/components/Timeline";
import { LiveBadge, LiveStatus, LiveUpdates } from "@/components/LiveUpdates";
import { FlowReplay } from "@/components/FlowReplay";
import { DetailLayout } from "@/components/DetailLayout";
import { SessionHotkeys } from "@/components/SessionHotkeys";
import { buildFlowGraph } from "@/lib/graph";
import { analyzeSession } from "@/lib/insights";
import { EndBadge } from "@/components/SessionEnd";
import { TestBadge } from "@/components/TestRuns";

type SearchParams = PageProps<"/">["searchParams"];

async function selectedFrom(searchParams: SearchParams) {
  const sp = await searchParams;
  const { all, sessions, filter, environment, environments, projects } = await sessionsFor(typeof sp.project === "string" ? sp.project : undefined, typeof sp.env === "string" ? sp.env : undefined);
  const selectedId = typeof sp.s === "string" && (!environment || sessions.some(s => s.id === sp.s)) ? sp.s : sessions[0]?.id;
  return { all, sessions, filter, environment, environments, projects, selectedId, fromUrl: typeof sp.project === "string" };
}

async function Sidebar({ searchParams }: { searchParams: SearchParams }) {
  const { all, sessions, filter, environment, environments, projects, selectedId, fromUrl } = await selectedFrom(searchParams);
  const sp = await searchParams;
  // Only a page of sessions is rendered; the selected one is always included.
  const pageSize = limits().pageSize;
  const shown = Math.max(pageSize, Number(sp.n) || 0);
  const visible = sessions.slice(0, shown);
  const selected = sessions.find((x) => x.id === selectedId);
  if (selected && !visible.includes(selected)) visible.push(selected);
  const rest = sessions.length - shown;
  const agents = [...new Set(all.map((x) => agentLabel(x.source)))].sort();
  const projectParam = filter ?? (sp.project === "all" ? "all" : undefined);
  const more = new URLSearchParams({
    ...(environment ? { env: environment } : {}),
    ...(projectParam ? { project: projectParam } : {}),
    ...(selectedId ? { s: selectedId } : {}),
    n: String(shown + pageSize),
  });
  return (
    <>
      <EnvironmentPicker options={environments} current={environment} />
      <ProjectPicker
        projects={projects}
        total={all.length}
        matching={sessions.length}
        current={filter}
        fromUrl={fromUrl}
        serverDefault={Boolean(defaultProject())}
      />
      <p className="px-4 pt-2 text-xs text-zinc-400">
        {filter ? `${sessions.length} of ${all.length}` : sessions.length} {agents.length === 1 ? `${agents[0]} ` : ""}sessions ·{" "}
        <kbd className="font-mono">J</kbd>/<kbd className="font-mono">K</kbd> to switch
      </p>
      <SessionList sessions={visible} selectedId={selectedId} project={projectParam} environment={environment} showAgent={agents.length > 1} />
      {rest > 0 && (
        <Link
          href={`/?${more}`}
          scroll={false}
          className="mx-2 mb-3 block rounded-lg border border-zinc-800 px-3 py-2 text-center text-xs text-zinc-300 hover:bg-zinc-900"
        >
          Show {Math.min(rest, pageSize)} more ({rest} older)
        </Link>
      )}
      <SessionHotkeys ids={visible.map((x) => x.id)} selectedId={selectedId} project={projectParam} environment={environment} />
    </>
  );
}

async function Detail({ searchParams }: { searchParams: SearchParams }) {
  const { selectedId } = await selectedFrom(searchParams);
  const session = selectedId ? await getSession(selectedId) : undefined;
  if (!session) {
    return (
      <div className="grid h-full place-items-center p-8 text-center text-zinc-400">
        <div className="max-w-md space-y-2">
          <p className="text-lg font-semibold text-zinc-100">No session selected</p>
          <p>Pick a session on the left. New Claude Code, Codex and OpenCode sessions appear there as soon as the agent writes them.</p>
        </div>
      </div>
    );
  }
  const s = session.summary;
  const graph = buildFlowGraph(session.events, s.cwd);
  const insights = analyzeSession(session.events, { live: session.live });
  return (
    <div className="space-y-6 px-4 py-6 md:px-8">
      <header>
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
          {session.live ? <LiveBadge /> : insights.end.status !== "unknown" && <EndBadge end={insights.end} />}
          {insights.loops.length > 0 && (
            <a
              href="#timeline-loops"
              className="rounded bg-orange-500/15 px-1.5 py-0.5 text-xs font-medium text-orange-300 ring-1 ring-orange-500/30 hover:ring-orange-400/70"
            >
              ↻ {insights.loops.length} possible loop{insights.loops.length === 1 ? "" : "s"}
            </a>
          )}
          <TestBadge tests={insights.tests} />
          <span className="text-sky-300">{s.sandbox ? "Sandbox · " + s.sandbox : "Host"}</span>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-zinc-300">{projectName(s.cwd)}</span>
          {s.gitBranch && <span className="font-mono">⎇ {s.gitBranch}</span>}
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            {[
              <span key="date">{formatDate(s.startedAt)}</span>,
              s.models.length > 0 && <span key="models">{s.models.join(", ")}</span>,
              <span key="agent">
                {agentLabel(s.source)}
                {s.agentVersion ? ` ${s.agentVersion}` : ""}
              </span>,
              <span key="id" className="font-mono" title={`Session ${s.id}`}>
                {s.id.slice(0, s.source === "claude-code" ? 8 : 14)}
              </span>,
              Boolean(s.maskedSecrets) && (
                <span
                  key="masked"
                  title="Values that look like secrets (API keys, tokens, passwords, private keys) are shown as ••••••••. The transcript itself is unchanged. Start with --no-mask-secrets to show them."
                >
                  {s.maskedSecrets} {s.maskedSecrets === 1 ? "secret" : "secrets"} masked
                </span>
              ),
            ]
              .filter(Boolean)
              .flatMap((item, i) => (i ? [<span key={`sep-${i}`} aria-hidden className="text-zinc-600">·</span>, item] : [item]))}
          </span>
          <a
            href={`/pulse?s=${encodeURIComponent(s.id)}`}
            target="agent-pulse"
            className="ml-auto text-violet-300 hover:text-violet-200"
            title="Watch this session in Agent Pulse (opens in its own window, e.g. for a second screen)"
          >
            ✦ Open in Agent Pulse (experimental)
          </a>
        </div>
        <h2 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-50">{s.title}</h2>
        {Boolean(s.truncatedEvents || s.omittedLines) && (
          <p className="mt-2 text-xs text-amber-300/90" role="note">
            Large transcript:{" "}
            {[
              s.truncatedEvents && `${s.truncatedEvents} ${s.truncatedEvents === 1 ? "event was" : "events were"} shortened`,
              s.omittedLines && `${s.omittedLines} oversized ${s.omittedLines === 1 ? "line was" : "lines were"} skipped`,
            ]
              .filter(Boolean)
              .join(" and ")}{" "}
            to keep memory low. Limits can be raised, see “Limits” in the README.
          </p>
        )}
      </header>
      <DetailLayout
        flow={
          <section className="flex min-h-0 flex-1 flex-col">
            <h3 className="mb-3 flex flex-wrap items-center gap-x-2 text-sm font-semibold text-zinc-200">
              Agent Flow <span className="font-normal text-zinc-400">&amp; Replay</span>
              <span className="text-xs font-normal text-zinc-400">
                <span className="text-sky-300">❯ Prompt</span> → <span className="text-violet-300">✦ Agent</span> →{" "}
                <span className="text-amber-300">⚙ Tools</span> / <span className="text-pink-300">⑂ Subagents</span> →{" "}
                <span className="text-emerald-300">▤ Files</span> (<span className="text-zinc-300">▢ ⇢ read</span>) · <span className="text-orange-300">↻ possible loop</span> ·{" "}
                <span className="text-emerald-300">●</span>/<span className="text-red-300">●</span> tests green/red · click a node for
                details
              </span>
            </h3>
            <ModelTrail key={s.id} sessionId={s.id} turns={modelTrail(session.events)} eventNodes={graph.eventNodes}>
              <FlowReplay sessionId={s.id} graph={graph} />
            </ModelTrail>
          </section>
        }
        ledger={<SessionOverview s={s} insights={insights} />}
        timeline={
          <section>
            <Timeline sessionId={s.id} events={session.events} cwd={s.cwd} eventNodes={graph.eventNodes} insights={insights} />
          </section>
        }
      />
    </div>
  );
}

const Loading = ({ label }: { label: string }) => (
  <div className="animate-pulse p-6 text-sm text-zinc-400">{label}</div>
);

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <div className="flex h-screen flex-col md:flex-row">
      <aside className="flex max-h-[38vh] shrink-0 flex-col border-b border-zinc-800 bg-zinc-950 md:max-h-none md:w-80 md:border-b-0 md:border-r">
        <header className="border-b border-zinc-800 px-4 py-4">
          <h1 className="text-lg font-semibold tracking-tight">
            <span className="text-zinc-500">javamark</span> agent<span className="text-violet-400">·</span>dashboard
          </h1>
          <p className="text-xs text-zinc-400">What is my coding agent doing?</p>
          <p className="mt-2 text-xs">
            <a
              href="/pulse"
              target="agent-pulse"
              className="shrink-0 rounded-md border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 font-medium text-violet-200 hover:border-violet-400/60"
              title="Agent Pulse (experimental): all live sessions at a glance, made for a second screen when several agents run in parallel (opens in its own window)"
            >
              ✦ Agent Pulse <span className="font-normal text-violet-300/70">experimental</span>
            </a>
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-zinc-400" title="Version · commit · build">
            {buildInfo().label}
          </p>
          <div className="mt-2">
            <Suspense fallback={<LiveStatus state="connecting" />}>
              <LiveUpdates />
            </Suspense>
          </div>
        </header>
        <div className="flex-1 overflow-y-auto">
          <Suspense fallback={<Loading label="Loading sessions…" />}>
            <Sidebar searchParams={searchParams} />
          </Suspense>
        </div>
      </aside>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <Suspense fallback={<Loading label="Loading session…" />}>
          <Detail searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
