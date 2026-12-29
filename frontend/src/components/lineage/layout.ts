import dagre from "@dagrejs/dagre";

import type { LineageEdge, LineageGraph, LineageNode } from "@/lib/types";

export const NODE_WIDTH = 248;
export const NODE_HEIGHT = 76;

export type Direction = "up" | "down";
export type Toggles = Record<string, Partial<Record<Direction, boolean>>>;

export interface MergedGraph {
  rootId: string;
  nodes: Map<string, LineageNode>;
  edges: Map<string, LineageEdge>;
}

/** Union of the base graph and any on-demand expansions (base wins on conflicts). */
export function mergeGraphs(base: LineageGraph, extras: LineageGraph[]): MergedGraph {
  const nodes = new Map<string, LineageNode>();
  const edges = new Map<string, LineageEdge>();
  for (const g of [base, ...extras]) {
    for (const n of g.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of g.edges) if (!edges.has(e.id)) edges.set(e.id, e);
  }
  // Depth is relative to the root of whichever graph a node came from; re-derive
  // it from the base root so default open/closed state is consistent.
  const depth = new Map<string, number>([[base.root_id, 0]]);
  const queue = [base.root_id];
  const outgoing = groupBy([...edges.values()], (e) => e.source);
  const incoming = groupBy([...edges.values()], (e) => e.target);
  while (queue.length) {
    const id = queue.shift()!;
    const d = depth.get(id)!;
    if (d >= 0) {
      for (const e of outgoing.get(id) ?? []) {
        if (!depth.has(e.target)) {
          depth.set(e.target, d + 1);
          queue.push(e.target);
        }
      }
    }
    if (d <= 0) {
      for (const e of incoming.get(id) ?? []) {
        if (!depth.has(e.source)) {
          depth.set(e.source, d - 1);
          queue.push(e.source);
        }
      }
    }
  }
  for (const [id, n] of nodes) {
    const d = depth.get(id);
    if (d !== undefined && d !== n.depth) nodes.set(id, { ...n, depth: d });
  }
  return { rootId: base.root_id, nodes, edges };
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

/** Default: upstream nodes open upward, downstream nodes open downward, root both. */
export function isOpen(node: LineageNode, dir: Direction, toggles: Toggles): boolean {
  const override = toggles[node.id]?.[dir];
  if (override !== undefined) return override;
  return dir === "down" ? node.depth >= 0 : node.depth <= 0;
}

/** Fixed-point walk from the root honouring each node's open/collapsed state. */
export function visibleSet(graph: MergedGraph, toggles: Toggles): Set<string> {
  const outgoing = groupBy([...graph.edges.values()], (e) => e.source);
  const incoming = groupBy([...graph.edges.values()], (e) => e.target);
  const visible = new Set<string>([graph.rootId]);
  const queue = [graph.rootId];
  while (queue.length) {
    const id = queue.shift()!;
    const node = graph.nodes.get(id);
    if (!node) continue;
    const next: string[] = [];
    if (isOpen(node, "down", toggles)) next.push(...(outgoing.get(id) ?? []).map((e) => e.target));
    if (isOpen(node, "up", toggles)) next.push(...(incoming.get(id) ?? []).map((e) => e.source));
    for (const n of next) {
      if (!visible.has(n) && graph.nodes.has(n)) {
        visible.add(n);
        queue.push(n);
      }
    }
  }
  return visible;
}

export interface NodeCounts {
  visibleUp: number;
  visibleDown: number;
  loadedUp: number;
  loadedDown: number;
}

export function countEdges(graph: MergedGraph, visible: Set<string>): Map<string, NodeCounts> {
  const counts = new Map<string, NodeCounts>();
  const get = (id: string) => {
    let c = counts.get(id);
    if (!c) {
      c = { visibleUp: 0, visibleDown: 0, loadedUp: 0, loadedDown: 0 };
      counts.set(id, c);
    }
    return c;
  };
  for (const e of graph.edges.values()) {
    const both = visible.has(e.source) && visible.has(e.target);
    get(e.source).loadedDown += 1;
    get(e.target).loadedUp += 1;
    if (both) {
      get(e.source).visibleDown += 1;
      get(e.target).visibleUp += 1;
    }
  }
  return counts;
}

/** Left-to-right layered layout. */
export function layout(ids: string[], edges: LineageEdge[]): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 22, ranksep: 90, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  ids.forEach((id) => g.setNode(id, { width: NODE_WIDTH, height: NODE_HEIGHT }));
  edges.forEach((e) => g.setEdge(e.source, e.target));
  dagre.layout(g);
  const out = new Map<string, { x: number; y: number }>();
  ids.forEach((id) => {
    const n = g.node(id);
    out.set(id, { x: n.x - NODE_WIDTH / 2, y: n.y - NODE_HEIGHT / 2 });
  });
  return out;
}
