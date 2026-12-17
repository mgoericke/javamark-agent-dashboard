/**
 * Where Agent Flow points its camera: the whole session, or the newest turns at a
 * size one can read. Positions and heights come from `layoutFlow`.
 */
import { NODE_WIDTH, nodeHeight, type FlowGraph, type FlowNode } from "./graph";

export type FlowView = "auto" | "latest" | "all";

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}
interface Size {
  w: number;
  h: number;
}

/** Below this zoom the 11px node labels shrink under ~9px and are hard to read. */
const READABLE = 0.8;
/** Free space around the graph, in screen pixels. */
const PAD = 24;

const right = (nodes: FlowNode[]) => Math.max(0, ...nodes.map((n) => n.x + NODE_WIDTH));
const bottom = (nodes: FlowNode[]) => Math.max(0, ...nodes.map((n) => n.y + nodeHeight(n)));

function fitZoom(graph: FlowGraph, { w, h }: Size): number {
  return Math.min(1, (w - 2 * PAD) / Math.max(1, right(graph.nodes)), (h - 2 * PAD) / Math.max(1, bottom(graph.nodes)));
}

/** True if the whole graph only fits at an unreadable size. */
export const isLongGraph = (graph: FlowGraph, size: Size) => fitZoom(graph, size) < READABLE;

/**
 * Viewport for a view. "latest" shows `turn` (default: the last one) at the bottom with
 * the turns before it above; a turn taller than the area starts at its prompt instead.
 */
export function flowViewport(graph: FlowGraph, size: Size, view: "latest" | "all", turn?: number): Viewport {
  const { w, h } = size;
  const width = right(graph.nodes);
  if (view === "all") {
    const zoom = Math.max(0.1, fitZoom(graph, size));
    return { zoom, x: (w - width * zoom) / 2, y: Math.max(PAD, (h - bottom(graph.nodes) * zoom) / 2) };
  }
  const zoom = Math.max(0.6, Math.min(0.9, (w - 2 * PAD) / Math.max(1, width)));
  const x = Math.max(PAD, (w - width * zoom) / 2);
  const last = turn ?? Math.max(-1, ...graph.nodes.map((n) => n.turn ?? -1));
  const own = graph.nodes.filter((n) => n.turn === last);
  if (!own.length) return { zoom, x, y: PAD };
  const ids = new Set(own.map((n) => n.id));
  const fileIds = new Set(graph.edges.filter((e) => ids.has(e.source)).map((e) => e.target));
  const withFiles = [...own, ...graph.nodes.filter((n) => n.kind === "file" && fileIds.has(n.id))];
  const top = Math.min(...own.map((n) => n.y));
  const room = (h - 2 * PAD) / zoom;
  const end = [withFiles, own].map(bottom).find((b) => b - top <= room);
  const y = end === undefined ? PAD - top * zoom : h - PAD - end * zoom;
  // Never scroll past the first turn.
  return { zoom, x, y: Math.min(PAD, y) };
}
