/**
 * Turns a session's events into a flow graph: Prompt → Agent → Tools → Files,
 * with subagents as branches. Every node and edge carries `appearAt` (ms since
 * session start) so the UI can replay the build-up. `layoutFlow` assigns positions
 * and can collapse whole turns into one summary node to keep long sessions compact.
 */
import type { SessionEvent, ToolCallEvent } from "./schema";
import { detectLoops } from "./insights";
import { classifyTestRun, type TestStatus } from "./test-runs";
import { projectName, toolName } from "./format";
import { promptText } from "./prompt-text";
import { ideReadPath } from "./claude/ide-tools";

export type FlowNodeKind = "prompt" | "agent" | "tool" | "subagent" | "file" | "turn";

export interface FlowNode {
  id: string;
  kind: FlowNodeKind;
  label: string;
  sublabel?: string;
  x: number;
  y: number;
  appearAt: number;
  /** Updated while replaying: how many calls/messages happened up to a point in time. */
  hits: number[];
  errors: number;
  /** Turn the node belongs to (files are shared across turns). */
  turn?: number;
  /** Node this one hangs off (agent → prompt, tool → agent or subagent). */
  parent?: string;
  /** Possible loop: longest run of identical calls (same tool, same input) in this node. */
  loop?: number;
  /** Ms since session start when that run reached the loop threshold. */
  loopAt?: number;
  /** Test runs in this node (the "Tests" node), with the time their result was known. */
  tests?: { at: number; status: TestStatus }[];
  /** File nodes: first time the file was changed (undefined = only read so far). */
  changedAt?: number;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  appearAt: number;
  /** "read": a tool read the file (drawn dashed); default: data flow / change. */
  kind?: "read";
}

const edgeId = (source: string, target: string, kind?: "read") => `${source}${kind === "read" ? "~>" : "->"}${target}`;

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Sorted distinct appearance times, the replay steps. */
  steps: number[];
  durationMs: number;
  /** Number of turns (prompt + agent work). */
  turns: number;
  /** Event id -> node that shows it (for "show in graph" from the timeline). */
  eventNodes?: Record<string, string>;
}

const COL = { prompt: 0, agent: 300, tool: 600, subTool: 900, file: 1200 };
/** Smallest distance between two rows; taller nodes get more (see `rowOf`). */
const ROW = 74;
/** Node width in the UI (`w-56`). */
export const NODE_WIDTH = 224;

/** Height of a node as drawn: title line plus one line each for sublabel, tests and loop. */
export function nodeHeight(n: FlowNode): number {
  return 38 + (n.sublabel && n.kind !== "file" ? 19 : 0) + (n.tests?.length ? 21 : 0) + (n.loop ? 21 : 0);
}
const rowOf = (n: FlowNode) => Math.max(ROW, nodeHeight(n) + 14);

/** Shell calls that run tests are grouped into their own node. */
export const TESTS_LABEL = "Tests";

export const SUBAGENT_TOOLS = new Set(["Task", "Agent", "task", "subagent", "spawn_agent"]);

/** Tools that read one file, and the input keys that name it (Claude Code and OpenCode). */
const READ_TOOLS: Record<string, string[]> = {
  Read: ["file_path"],
  read: ["filePath", "file_path", "path"],
  NotebookRead: ["notebook_path"],
  Grep: ["path"],
  grep: ["path"],
};

/** The file a call read, if it read exactly one file. Grep only counts when its path is a file. */
export function readPath(e: ToolCallEvent, cwd?: string): string | undefined {
  const ide = ideReadPath(e.name, e.input, cwd);
  if (ide) return ide;
  const keys = READ_TOOLS[e.name];
  if (!keys || !e.input || typeof e.input !== "object") return undefined;
  const input = e.input as Record<string, unknown>;
  const raw = keys.map((k) => input[k]).find((v): v is string => typeof v === "string" && v.length > 0);
  if (!raw) return undefined;
  // Grep searches directories too; only a path whose last segment has an extension is taken as a file.
  if (/^grep$/i.test(e.name) && !/\.[\w-]+$/.test(raw.split("/").at(-1) ?? "")) return undefined;
  if (raw.startsWith("/") || /^[A-Za-z]:[\\/]/.test(raw) || !cwd) return raw;
  return `${cwd.replace(/\/$/, "")}/${raw.replace(/^\.\//, "")}`;
}

/** MCP tools: the tool as label, its server below. */
function toolLabel(raw: string) {
  const { name, server } = toolName(raw);
  return { label: name, ...(server && { sublabel: server }) };
}

function shortPath(p: string, cwd?: string): string {
  const rel = cwd && p.startsWith(cwd + "/") ? p.slice(cwd.length + 1) : p;
  if (rel === "." || rel === cwd) return `${projectName(cwd)}/`;
  const parts = rel.split("/");
  return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : rel;
}

export function buildFlowGraph(events: SessionEvent[], cwd?: string): FlowGraph {
  const { graph, members } = buildFlow(events, cwd);
  const eventNodes: Record<string, string> = {};
  for (const [nodeId, list] of members) for (const e of list) eventNodes[e.id] ??= nodeId;
  return { ...layoutFlow(graph), eventNodes };
}

/**
 * Assigns positions. Turns listed in `collapsed` become a single summary node
 * (`turn:<n>`) that aggregates the activity of everything inside the turn.
 */
export function layoutFlow(graph: FlowGraph, collapsed: ReadonlySet<number> = new Set()): FlowGraph {
  const rep = new Map<string, string>(); // node id → id it is drawn as
  const summaries = new Map<number, FlowNode>();
  const byTurn = new Map<number, FlowNode[]>();
  const files: FlowNode[] = [];
  for (const n of graph.nodes) {
    if (n.turn === undefined) {
      files.push(n);
      rep.set(n.id, n.id);
      continue;
    }
    if (!byTurn.has(n.turn)) byTurn.set(n.turn, []);
    byTurn.get(n.turn)!.push(n);
    if (!collapsed.has(n.turn)) {
      rep.set(n.id, n.id);
      continue;
    }
    let sum = summaries.get(n.turn);
    if (!sum) {
      sum = { id: `turn:${n.turn}`, kind: "turn", label: `Turn ${n.turn + 1}`, x: 0, y: 0, appearAt: n.appearAt, hits: [], errors: 0, turn: n.turn };
      summaries.set(n.turn, sum);
    }
    if (n.kind === "prompt") sum.label = n.label;
    sum.appearAt = Math.min(sum.appearAt, n.appearAt);
    sum.hits.push(...n.hits);
    sum.errors += n.errors;
    if (n.tests) sum.tests = [...(sum.tests ?? []), ...n.tests].sort((a, b) => a.at - b.at);
    if (n.loop) {
      sum.loop = Math.max(sum.loop ?? 0, n.loop);
      sum.loopAt = Math.min(sum.loopAt ?? Infinity, n.loopAt ?? n.appearAt);
    }
    rep.set(n.id, sum.id);
  }

  const out: FlowNode[] = [];
  const pos = new Map<string, FlowNode>();
  let y = 0;
  for (const turn of [...byTurn.keys()].sort((a, b) => a - b)) {
    const sum = summaries.get(turn);
    if (sum) {
      const members = byTurn.get(turn)!;
      const tools = members.filter((n) => n.kind === "tool").reduce((a, n) => a + n.hits.length, 0);
      const subs = members.filter((n) => n.kind === "subagent").length;
      sum.sublabel = [`${tools} tool call${tools === 1 ? "" : "s"}`, subs ? `${subs} subagent${subs === 1 ? "" : "s"}` : ""]
        .filter(Boolean)
        .join(" · ");
      sum.hits.sort((a, b) => a - b);
      const placed = { ...sum, x: COL.prompt, y };
      out.push(placed);
      pos.set(placed.id, placed);
      y += rowOf(placed);
      continue;
    }
    const colNext = new Map<number, number>();
    const place = (n: FlowNode, x: number, desired: number) => {
      const yy = Math.max(desired, colNext.get(x) ?? y);
      colNext.set(x, yy + rowOf(n));
      return yy;
    };
    for (const n of byTurn.get(turn)!) {
      const parentY = n.parent ? pos.get(n.parent)?.y ?? y : y;
      const x =
        n.kind === "prompt" ? COL.prompt
        : n.kind === "agent" ? COL.agent
        : n.parent?.startsWith("subagent:") ? COL.subTool
        : COL.tool;
      const placed = { ...n, x, y: place(n, x, parentY) };
      out.push(placed);
      pos.set(placed.id, placed);
    }
    y = Math.max(y + ROW, ...colNext.values());
  }

  const edges = new Map<string, FlowEdge>();
  for (const e of graph.edges) {
    const source = rep.get(e.source) ?? e.source;
    const target = rep.get(e.target) ?? e.target;
    if (source === target) continue;
    const id = edgeId(source, target, e.kind);
    const prev = edges.get(id);
    if (!prev || e.appearAt < prev.appearAt) edges.set(id, { id, source, target, appearAt: e.appearAt, ...(e.kind && { kind: e.kind }) });
  }

  let fileY = 0;
  for (const f of files) {
    const firstIn = [...edges.values()].filter((e) => e.target === f.id).sort((a, b) => a.appearAt - b.appearAt)[0];
    const desired = firstIn ? pos.get(firstIn.source)?.y ?? 0 : 0;
    const placed = { ...f, x: COL.file, y: Math.max(desired, fileY) };
    fileY = placed.y + ROW;
    out.push(placed);
  }
  return { ...graph, nodes: out, edges: [...edges.values()] };
}

/** The events that make up each node (used for the node detail panel). */
export function flowNodeEvents(events: SessionEvent[], cwd?: string): Map<string, SessionEvent[]> {
  return buildFlow(events, cwd).members;
}

function buildFlow(events: SessionEvent[], cwd?: string) {
  const members = new Map<string, SessionEvent[]>();
  const member = (nodeId: string, e: SessionEvent) => {
    const list = members.get(nodeId);
    if (list) list.push(e);
    else members.set(nodeId, [e]);
  };
  const callById = new Map<string, SessionEvent>();
  const nodes = new Map<string, FlowNode>();
  const edges = new Map<string, FlowEdge>();
  const start = events.length ? Date.parse(events[0].timestamp) : 0;
  const addNode = (n: Omit<FlowNode, "hits" | "errors" | "x" | "y">) => {
    const node: FlowNode = { ...n, x: 0, y: 0, hits: [], errors: 0 };
    nodes.set(node.id, node);
    return node;
  };
  const addEdge = (source: string, target: string, t: number, kind?: "read") => {
    const id = edgeId(source, target, kind);
    if (!edges.has(id)) edges.set(id, { id, source, target, appearAt: t, ...(kind && { kind }) });
  };
  const fileNode = (path: string, t: number) => {
    const id = `file:${path}`;
    return nodes.get(id) ?? addNode({ id, kind: "file", label: shortPath(path, cwd), sublabel: path, appearAt: t });
  };
  /** A tool that read a file: dashed edge from the tool node to the file. */
  const addRead = (from: FlowNode, e: ToolCallEvent, t: number) => {
    const path = readPath(e, cwd);
    if (!path || e.isError) return;
    const file = fileNode(path, t);
    file.hits.push(t);
    member(file.id, e);
    addEdge(from.id, file.id, t, "read");
  };

  let turn = -1;
  let agent: FlowNode | undefined;
  const toolNodeByCall = new Map<string, FlowNode>();
  const subagentByAgentId = new Map<string, FlowNode>();
  const unassignedSubagents: FlowNode[] = [];

  /** Red/green marker data; a red run is not counted as a tool error, it has its own marker. */
  const addTestRun = (node: FlowNode, status: TestStatus, e: { completedAt?: string }, t: number) => {
    if (status === "running") return;
    const at = e.completedAt ? Math.max(t, Date.parse(e.completedAt) - start) : t;
    (node.tests ??= []).push({ at, status });
    node.tests.sort((a, b) => a.at - b.at);
  };

  const ensureAgent = (t: number) => {
    if (agent) return agent;
    turn++;
    agent = addNode({ id: `agent:${turn}`, kind: "agent", label: "Agent", appearAt: t, turn });
    return agent;
  };

  for (const e of events) {
    const t = Date.parse(e.timestamp) - start;
    if (e.kind === "tool_call") callById.set(e.toolUseId, e);

    if (!e.agentId) {
      if (e.kind === "user_prompt") {
        turn++;
        const label = promptText(e.text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Prompt";
        const prompt = addNode({ id: `prompt:${turn}`, kind: "prompt", label, appearAt: t, turn });
        member(prompt.id, e);
        agent = addNode({ id: `agent:${turn}`, kind: "agent", label: "Agent", appearAt: t, turn, parent: prompt.id });
        addEdge(prompt.id, agent.id, t);
        continue;
      }
      if (e.kind === "assistant_message") {
        const a = ensureAgent(t);
        a.hits.push(t);
        member(a.id, e);
        continue;
      }
      if (e.kind === "thinking" || e.kind === "token_usage") {
        member(ensureAgent(t).id, e);
        continue;
      }
      if (e.kind === "subagent") {
        const a = ensureAgent(t);
        const sub = addNode({
          id: `subagent:${e.toolUseId}`,
          kind: "subagent",
          label: e.subagentType ?? "Subagent",
          sublabel: e.description,
          appearAt: t,
          turn,
          parent: a.id,
        });
        toolNodeByCall.set(e.toolUseId, sub);
        member(sub.id, e);
        const call = callById.get(e.toolUseId);
        if (call) member(sub.id, call);
        if (e.childId) subagentByAgentId.set(e.childId, sub);
        else unassignedSubagents.push(sub);
        addEdge(a.id, sub.id, t);
        continue;
      }
      if (e.kind === "tool_call") {
        if (SUBAGENT_TOOLS.has(e.name)) continue; // represented by the subagent node
        const a = ensureAgent(t);
        const test = classifyTestRun(e, start);
        const id = `tool:${turn}:${test ? TESTS_LABEL : e.name}`;
        const node = nodes.get(id) ?? addNode({ id, kind: "tool", ...toolLabel(test ? TESTS_LABEL : e.name), appearAt: t, turn, parent: a.id });
        node.hits.push(t);
        if (test) addTestRun(node, test.status, e, t);
        else if (e.isError) node.errors++;
        toolNodeByCall.set(e.toolUseId, node);
        member(node.id, e);
        addEdge(a.id, node.id, t);
        addRead(node, e, t);
        continue;
      }
    } else {
      // Inside a subagent: attach to the earliest unassigned subagent node started before.
      let sub = subagentByAgentId.get(e.agentId);
      if (!sub) {
        sub = unassignedSubagents.find((s) => s.appearAt <= t) ?? unassignedSubagents[0];
        if (sub) {
          unassignedSubagents.splice(unassignedSubagents.indexOf(sub), 1);
          subagentByAgentId.set(e.agentId, sub);
        }
      }
      if (sub && e.kind === "tool_call") {
        const test = classifyTestRun(e, start);
        const name = test ? TESTS_LABEL : e.name;
        const id = `${sub.id}:tool:${name}`;
        const node =
          nodes.get(id) ?? addNode({ id, kind: "tool", ...toolLabel(name), appearAt: t, turn: sub.turn, parent: sub.id });
        node.hits.push(t);
        if (test) addTestRun(node, test.status, e, t);
        else if (e.isError) node.errors++;
        toolNodeByCall.set(e.toolUseId, node);
        member(node.id, e);
        addEdge(sub.id, node.id, t);
        addRead(node, e, t);
        continue;
      }
      if (sub && e.kind === "assistant_message") sub.hits.push(t);
      if (sub && (e.kind === "assistant_message" || e.kind === "thinking" || e.kind === "token_usage" || e.kind === "user_prompt")) {
        member(sub.id, e);
      }
    }

    if (e.kind === "file_change") {
      const from = toolNodeByCall.get(e.toolUseId);
      const node = fileNode(e.path, t);
      node.changedAt ??= t;
      node.hits.push(t);
      member(node.id, e);
      if (from) addEdge(from.id, node.id, t);
    }
  }

  for (const loop of detectLoops(events)) {
    const n = toolNodeByCall.get(loop.toolUseIds[0]);
    if (!n) continue;
    n.loop = Math.max(n.loop ?? 0, loop.count);
    n.loopAt = Math.min(n.loopAt ?? Infinity, loop.detectedAt);
  }
  for (const n of nodes.values()) {
    if (n.kind === "agent") n.sublabel = `${n.hits.length} repl${n.hits.length === 1 ? "y" : "ies"}`;
  }
  const all = [...nodes.values()];
  // Test results arrive after their call started; they are steps too, so a run at the
  // very end of a session still gets its red/green marker in the replay.
  const steps = [...new Set([...all.flatMap((n) => [n.appearAt, ...n.hits, ...(n.tests ?? []).map((r) => r.at)])])].sort((a, b) => a - b);
  const end = Math.max(events.length ? Date.parse(events.at(-1)!.timestamp) - start : 0, steps.at(-1) ?? 0);
  const graph: FlowGraph = { nodes: all, edges: [...edges.values()], steps, durationMs: end, turns: turn + 1 };
  return { graph, members };
}
