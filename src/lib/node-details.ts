import { codeToHtml } from "shiki";
import { addUsage, emptyUsage, type SessionEvent, type TokenUsage } from "./schema";
import { buildFlowGraph, flowNodeEvents, type FlowNode } from "./graph";

const MAX_TEXT = 12_000;
const clip = (s: string | undefined) =>
  s && s.length > MAX_TEXT
    ? `${s.slice(0, MAX_TEXT)}\n… (${(s.length - MAX_TEXT).toLocaleString("en-US")} more characters not loaded)`
    : s;
const clipped = (s: string | undefined) => Boolean(s && s.length > MAX_TEXT);

export type DetailEvent = SessionEvent & { diffHtml?: string };

export interface NodeDetails {
  node: FlowNode;
  events: DetailEvent[];
  tokens?: TokenUsage;
  cwd?: string;
}

/** Everything that was processed in one flow node, with long texts clipped and diffs highlighted. */
export async function nodeDetails(
  events: SessionEvent[],
  nodeId: string,
  cwd?: string,
): Promise<NodeDetails | undefined> {
  const node = buildFlowGraph(events, cwd).nodes.find((n) => n.id === nodeId);
  if (!node) return undefined;
  const members = flowNodeEvents(events, cwd).get(nodeId) ?? [];

  let tokens: TokenUsage | undefined;
  const out: DetailEvent[] = [];
  for (const e of members) {
    if (e.kind === "token_usage") {
      tokens = addUsage(tokens ?? emptyUsage(), e.usage);
      continue;
    }
    switch (e.kind) {
      case "user_prompt":
      case "assistant_message":
      case "thinking":
        out.push({ ...e, text: clip(e.text) ?? "", truncated: e.truncated || clipped(e.text) });
        break;
      case "tool_call":
        out.push({ ...e, output: clip(e.output), partialOutput: clip(e.partialOutput), truncated: e.truncated || clipped(e.output ?? e.partialOutput) });
        break;
      case "subagent":
        out.push({ ...e, prompt: clip(e.prompt), truncated: e.truncated || clipped(e.prompt) });
        break;
      case "file_change":
        out.push({
          ...e,
          diffHtml: e.diff ? await codeToHtml(e.diff, { lang: "diff", theme: "github-dark-dimmed" }) : undefined,
        });
        break;
      default:
        out.push(e);
    }
  }
  return { node, events: out, tokens, cwd };
}
