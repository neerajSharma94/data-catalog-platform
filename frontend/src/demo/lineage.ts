/**
 * Port of app/services/lineage.py. The recursive CTEs become breadth-first walks over the
 * fixture's edges with the same depth limit (10), node cap (400) and per-path cycle safety.
 */

import type { ImpactReport, LineageGraph } from "@/lib/types";

import type { DemoState, FxDataset } from "./types";

export const MAX_DEPTH = 10;
export const MAX_NODES = 400;

function freshness(d: FxDataset): "fresh" | "stale" | "unknown" {
  return freshnessStatus(d.update_frequency, d.last_refreshed_at);
}

const SLA_HOURS: Record<string, number | null> = {
  realtime: 1,
  hourly: 3,
  daily: 36,
  weekly: 8 * 24,
  monthly: 33 * 24,
  ad_hoc: null,
};

/** Port of app.services.freshness.freshness_status. */
export function freshnessStatus(frequency: string, lastRefreshed: string | null, now = Date.now()) {
  if (!lastRefreshed) return "unknown" as const;
  const sla = SLA_HOURS[frequency];
  if (sla === null || sla === undefined) return "fresh" as const;
  return now - Date.parse(lastRefreshed) <= sla * 3_600_000 ? ("fresh" as const) : ("stale" as const);
}

export function slaHours(frequency: string) {
  return SLA_HOURS[frequency] ?? null;
}

/** Minimum depth of every node reachable from `root` in one direction (root excluded). */
export function traverse(state: DemoState, root: string, direction: "up" | "down", maxDepth: number) {
  const out = new Map<string, number>();
  if (maxDepth <= 0) return out;
  const limit = Math.min(maxDepth, MAX_DEPTH);
  const next = new Map<string, string[]>();
  for (const e of state.edges) {
    const [from, to] = direction === "down" ? [e.upstream_id, e.downstream_id] : [e.downstream_id, e.upstream_id];
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  }
  let frontier = [root];
  const seen = new Set([root]);
  for (let depth = 1; depth <= limit && frontier.length; depth++) {
    const following: string[] = [];
    for (const id of frontier) {
      for (const n of next.get(id) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        out.set(n, depth);
        following.push(n);
      }
    }
    frontier = following;
  }
  return out;
}

export function directCounts(state: DemoState) {
  const ups = new Map<string, number>();
  const downs = new Map<string, number>();
  for (const e of state.edges) {
    ups.set(e.downstream_id, (ups.get(e.downstream_id) ?? 0) + 1);
    downs.set(e.upstream_id, (downs.get(e.upstream_id) ?? 0) + 1);
  }
  return { ups, downs };
}

export function lineageGraph(
  state: DemoState,
  root: string,
  upstreamDepth: number,
  downstreamDepth: number,
): LineageGraph {
  const ups = traverse(state, root, "up", upstreamDepth);
  const downs = traverse(state, root, "down", downstreamDepth);
  let depthOf = new Map<string, number>([[root, 0]]);
  for (const [id, d] of ups) if (!depthOf.has(id)) depthOf.set(id, -d);
  for (const [id, d] of downs) if (!depthOf.has(id)) depthOf.set(id, d);

  const truncated = depthOf.size > MAX_NODES;
  if (truncated) {
    const keep = [...depthOf.keys()].sort((a, b) => Math.abs(depthOf.get(a)!) - Math.abs(depthOf.get(b)!));
    depthOf = new Map(keep.slice(0, MAX_NODES).map((id) => [id, depthOf.get(id)!]));
  }

  const teams = new Map(state.teams.map((t) => [t.id, t.name]));
  const { ups: upCounts, downs: downCounts } = directCounts(state);
  const nodes = state.datasets
    .filter((d) => depthOf.has(d.id))
    .map((d) => ({
      id: d.id,
      urn: d.urn,
      name: d.name,
      title: d.title,
      domain: d.domain,
      dataset_type: d.dataset_type,
      owner_team: teams.get(d.owner_team_id) ?? "",
      certified: d.certified,
      quality_status: d.quality_status,
      freshness_status: freshness(d),
      has_pii: d.columns.some((c) => c.is_pii),
      depth: depthOf.get(d.id)!,
      upstream_count: upCounts.get(d.id) ?? 0,
      downstream_count: downCounts.get(d.id) ?? 0,
      columns: d.columns.map((c) => ({ name: c.name, data_type: c.data_type, is_pii: c.is_pii })),
    }));
  const edges = state.edges
    .filter((e) => depthOf.has(e.upstream_id) && depthOf.has(e.downstream_id))
    .map((e) => ({
      id: e.id,
      source: e.upstream_id,
      target: e.downstream_id,
      transformation: e.transformation,
      column_mappings: e.column_mappings.map((m) => ({ ...m })),
    }));
  return { root_id: root, truncated, nodes, edges };
}

/** Datasets reachable from (root, column) by following column mappings downstream. */
function columnImpact(state: DemoState, root: string, column: string) {
  const depthOf = new Map<string, number>();
  const columns = new Map<string, Set<string>>();
  const byUpstream = new Map<string, typeof state.edges>();
  for (const e of state.edges) {
    const list = byUpstream.get(e.upstream_id);
    if (list) list.push(e);
    else byUpstream.set(e.upstream_id, [e]);
  }
  type Item = { dataset: string; column: string; depth: number; path: Set<string> };
  let frontier: Item[] = [{ dataset: root, column, depth: 0, path: new Set([root]) }];
  const visited = new Set<string>();
  while (frontier.length) {
    const following: Item[] = [];
    for (const item of frontier) {
      if (item.depth >= MAX_DEPTH) continue;
      for (const e of byUpstream.get(item.dataset) ?? []) {
        if (item.path.has(e.downstream_id)) continue;
        for (const m of e.column_mappings) {
          if (m.source_column !== item.column) continue;
          const key = `${e.downstream_id}\u0000${m.target_column}`;
          const depth = item.depth + 1;
          depthOf.set(e.downstream_id, Math.min(depthOf.get(e.downstream_id) ?? MAX_DEPTH, depth));
          const set = columns.get(e.downstream_id) ?? new Set<string>();
          set.add(m.target_column);
          columns.set(e.downstream_id, set);
          if (visited.has(key)) continue;
          visited.add(key);
          following.push({
            dataset: e.downstream_id,
            column: m.target_column,
            depth,
            path: new Set([...item.path, e.downstream_id]),
          });
        }
      }
    }
    frontier = following;
  }
  return { depthOf, columns };
}

export function impactAnalysis(state: DemoState, root: string, column: string | null): ImpactReport {
  let depthOf: Map<string, number>;
  let impactedCols = new Map<string, Set<string>>();
  if (column) {
    const r = columnImpact(state, root, column);
    depthOf = r.depthOf;
    impactedCols = r.columns;
  } else {
    depthOf = traverse(state, root, "down", MAX_DEPTH);
  }

  const teams = new Map(state.teams.map((t) => [t.id, t.name]));
  const datasets = state.datasets
    .filter((d) => depthOf.has(d.id))
    .sort((a, b) => depthOf.get(a.id)! - depthOf.get(b.id)! || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  const byTeam = new Map<string, number>();
  const items = datasets.map((d) => {
    const team = teams.get(d.owner_team_id) ?? "";
    byTeam.set(team, (byTeam.get(team) ?? 0) + 1);
    return {
      id: d.id,
      urn: d.urn,
      title: d.title,
      domain: d.domain,
      owner_team: team,
      certified: d.certified,
      quality_status: d.quality_status,
      depth: depthOf.get(d.id)!,
      columns: [...(impactedCols.get(d.id) ?? [])].sort(),
    };
  });

  let dashboards: ImpactReport["dashboards"] = [];
  if (depthOf.size) {
    const ids = new Set([...depthOf.keys(), root]);
    dashboards = state.dashboards
      .map((dash) => ({
        id: dash.id,
        name: dash.name,
        tiles: dash.tiles.filter((t) => {
          const cfg = t.config as { dataset_ids?: string[]; dataset_id?: string | null };
          return (cfg.dataset_ids ?? []).some((i) => ids.has(i)) || (!!cfg.dataset_id && ids.has(cfg.dataset_id));
        }).length,
      }))
      .filter((d) => d.tiles > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  return {
    root_id: root,
    column,
    total: items.length,
    max_depth: Math.max(0, ...depthOf.values()),
    certified_impacted: items.filter((i) => i.certified).length,
    teams: [...byTeam.entries()].map(([team, count]) => ({ team, count })).sort((a, b) => b.count - a.count),
    datasets: items,
    dashboards,
  };
}

/** Adding upstream -> downstream creates a cycle iff upstream is reachable from downstream. */
export function wouldCreateCycle(state: DemoState, upstream: string, downstream: string) {
  return traverse(state, downstream, "down", MAX_DEPTH * 3).has(upstream);
}
