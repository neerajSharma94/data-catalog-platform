import { describe, expect, it } from "vitest";

import type { LineageGraph, LineageNode } from "@/lib/types";

import { countEdges, layout, mergeGraphs, visibleSet } from "./layout";

function node(id: string, depth: number, up = 0, down = 0): LineageNode {
  return {
    id,
    urn: `wh.${id}`,
    name: id,
    title: id.toUpperCase(),
    domain: "sales",
    dataset_type: "table",
    owner_team: "Team",
    certified: false,
    quality_status: "healthy",
    freshness_status: "fresh",
    has_pii: false,
    depth,
    upstream_count: up,
    downstream_count: down,
    columns: [],
  };
}
const edge = (source: string, target: string) => ({
  id: `${source}-${target}`,
  source,
  target,
  transformation: "",
  column_mappings: [],
});

// raw -> stg -> ROOT -> mart -> report, plus ROOT -> other
const base: LineageGraph = {
  root_id: "root",
  truncated: false,
  nodes: [
    node("raw", -2, 0, 1),
    node("stg", -1, 1, 1),
    node("root", 0, 1, 2),
    node("mart", 1, 1, 1),
    node("other", 1, 1, 0),
  ],
  edges: [edge("raw", "stg"), edge("stg", "root"), edge("root", "mart"), edge("root", "other")],
};

describe("lineage visibility", () => {
  it("shows the whole base graph by default", () => {
    const g = mergeGraphs(base, []);
    expect([...visibleSet(g, {})].sort()).toEqual(["mart", "other", "raw", "root", "stg"]);
  });

  it("collapsing a node hides what is only reachable through it", () => {
    const g = mergeGraphs(base, []);
    expect([...visibleSet(g, { stg: { up: false } })].sort()).toEqual(["mart", "other", "root", "stg"]);
    expect([...visibleSet(g, { root: { down: false } })].sort()).toEqual(["raw", "root", "stg"]);
  });

  it("reports hidden neighbours so the UI can offer to expand them", () => {
    const g = mergeGraphs(base, []);
    const visible = visibleSet(g, {});
    const counts = countEdges(g, visible);
    // mart has one downstream dataset that is not loaded yet.
    expect(g.nodes.get("mart")!.downstream_count - counts.get("mart")!.visibleDown).toBe(1);
  });

  it("merges on-demand expansions and re-derives depth from the root", () => {
    const expansion: LineageGraph = {
      root_id: "mart",
      truncated: false,
      nodes: [node("mart", 0, 1, 1), node("report", 1, 1, 0)],
      edges: [edge("mart", "report")],
    };
    const g = mergeGraphs(base, [expansion]);
    expect(g.nodes.get("report")!.depth).toBe(2);
    expect(g.nodes.get("mart")!.depth).toBe(1); // base wins
    expect(visibleSet(g, {}).has("report")).toBe(true);
  });
});

describe("layout", () => {
  it("places upstream datasets left of downstream ones", () => {
    const pos = layout(
      base.nodes.map((n) => n.id),
      base.edges,
    );
    expect(pos.get("raw")!.x).toBeLessThan(pos.get("stg")!.x);
    expect(pos.get("stg")!.x).toBeLessThan(pos.get("root")!.x);
    expect(pos.get("root")!.x).toBeLessThan(pos.get("mart")!.x);
  });
});
