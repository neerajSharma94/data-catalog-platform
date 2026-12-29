"use client";

import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
} from "@xyflow/react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Crosshair, ExternalLink, Maximize2, RotateCcw, X, Zap } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BarList } from "@/components/charts/figures";
import { CertifiedBadge, PiiBadge, QualityBadge } from "@/components/ui/badges";
import { Button, EmptyState, Select, Skeleton, Spinner } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { cn, humanize } from "@/lib/format";
import { qk, useImpact, useLineage } from "@/lib/queries";
import { useTheme } from "@/lib/theme";
import type { ImpactReport, LineageEdge, LineageGraph } from "@/lib/types";

import { DatasetNode, type DatasetFlowNode } from "./dataset-node";
import { NODE_HEIGHT, countEdges, layout, mergeGraphs, visibleSet, type Direction, type Toggles } from "./layout";

const nodeTypes = { dataset: DatasetNode };
const MIN_FIT_ZOOM = 0.65;
// Leave room for the toolbar overlay at the top and the zoom controls at the bottom.
const FIT_PADDING = { x: "40px", top: "72px", bottom: "48px" } as const;

type Selection = { kind: "node"; id: string } | { kind: "edge"; id: string } | null;

export interface LineageExplorerProps {
  datasetId: string;
  columns: string[];
  height?: string;
  fullscreenHref?: string;
}

export function LineageExplorer(props: LineageExplorerProps) {
  return (
    <ReactFlowProvider>
      {/* Keyed by dataset so exploration state resets when re-centring on another node. */}
      <Explorer key={props.datasetId} {...props} />
    </ReactFlowProvider>
  );
}

function Explorer({ datasetId, columns, height = "640px", fullscreenHref }: LineageExplorerProps) {
  const [depth, setDepth] = useState(1);
  const { data: base, isLoading, error } = useLineage(datasetId, depth, depth);
  const [extras, setExtras] = useState<LineageGraph[]>([]);
  const [toggles, setToggles] = useState<Toggles>({});
  const [loadingNode, setLoadingNode] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [impactOn, setImpactOn] = useState(false);
  const [impactColumn, setImpactColumn] = useState<string>("");
  const impact = useImpact(datasetId, impactColumn || null, impactOn);
  const qc = useQueryClient();
  const { fitView, getZoom, getViewport, setCenter } = useReactFlow();
  const canvasRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();

  const changeDepth = (d: number) => {
    setDepth(d);
    setExtras([]);
    setToggles({});
    setSelection(null);
  };

  const graph = useMemo(() => (base ? mergeGraphs(base, extras) : null), [base, extras]);

  const onToggle = useCallback(
    async (id: string, dir: Direction, expand: boolean) => {
      setToggles((t) => ({ ...t, [id]: { ...t[id], [dir]: expand } }));
      if (!expand || !graph) return;
      const node = graph.nodes.get(id);
      const loaded = [...graph.edges.values()].filter((e) => (dir === "down" ? e.source === id : e.target === id));
      const total = dir === "down" ? node?.downstream_count : node?.upstream_count;
      if (total !== undefined && loaded.length >= total) return;
      setLoadingNode(id);
      try {
        const up = dir === "up" ? 1 : 0;
        const down = dir === "down" ? 1 : 0;
        const g = await qc.fetchQuery({
          queryKey: qk.lineage(id, up, down),
          queryFn: () =>
            api<LineageGraph>(`/datasets/${id}/lineage`, { query: { upstream_depth: up, downstream_depth: down } }),
        });
        setExtras((xs) => [...xs, g]);
      } finally {
        setLoadingNode(null);
      }
    },
    [graph, qc],
  );

  const impactSets = useMemo(() => {
    if (!impactOn || !impact.data) return null;
    return {
      ids: new Map(impact.data.datasets.map((d) => [d.id, d])),
    };
  }, [impactOn, impact.data]);

  const { nodes, edges, hiddenTotal } = useMemo(() => {
    if (!graph) return { nodes: [] as DatasetFlowNode[], edges: [] as Edge[], hiddenTotal: 0 };
    const visible = visibleSet(graph, toggles);
    const counts = countEdges(graph, visible);
    const visibleEdges = [...graph.edges.values()].filter((e) => visible.has(e.source) && visible.has(e.target));
    const positions = layout([...visible], visibleEdges);
    let hiddenTotal = 0;
    const nodes: DatasetFlowNode[] = [...visible].map((id) => {
      const d = graph.nodes.get(id)!;
      const c = counts.get(id) ?? { visibleUp: 0, visibleDown: 0, loadedUp: 0, loadedDown: 0 };
      const hiddenUp = Math.max(0, d.upstream_count - c.visibleUp);
      const hiddenDown = Math.max(0, d.downstream_count - c.visibleDown);
      hiddenTotal += hiddenDown + hiddenUp;
      const impacted = impactSets?.ids.get(id);
      return {
        id,
        type: "dataset",
        position: positions.get(id)!,
        selected: selection?.kind === "node" && selection.id === id,
        data: {
          dataset: d,
          isRoot: id === graph.rootId,
          hiddenUp,
          hiddenDown,
          canCollapseUp: c.visibleUp > 0,
          canCollapseDown: c.visibleDown > 0,
          emphasis: impactSets ? (impacted ? "impacted" : id === graph.rootId ? "none" : "dimmed") : "none",
          impactDepth: impacted?.depth,
          impactColumns: impacted?.columns,
          onToggle: (nid, dir, expand) => void onToggle(nid, dir, expand),
        },
      };
    });
    const edges: Edge[] = visibleEdges.map((e) => {
      const hot =
        impactSets && (e.source === graph.rootId || impactSets.ids.has(e.source)) && impactSets.ids.has(e.target);
      const isSelected = selection?.kind === "edge" && selection.id === e.id;
      const stroke = hot ? "var(--critical)" : isSelected ? "var(--accent)" : "var(--border-strong)";
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        animated: !!hot,
        style: { stroke, strokeWidth: hot || isSelected ? 2 : 1.5, opacity: impactSets && !hot ? 0.35 : 1 },
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 16, height: 16 },
        interactionWidth: 16,
      };
    });
    return { nodes, edges, hiddenTotal };
  }, [graph, toggles, impactSets, selection, onToggle]);

  const selectedNode = selection?.kind === "node" ? graph?.nodes.get(selection.id) : undefined;
  const selectedEdge = selection?.kind === "edge" ? graph?.edges.get(selection.id) : undefined;
  const panelOpen = impactOn || !!selectedNode || !!selectedEdge;

  // Re-fit when the visible graph changes, when impact results arrive (fit to the root plus
  // the impacted datasets), or when the side panel opens/closes (it takes width from the
  // canvas). Selecting another node while the panel is open leaves the viewport alone.
  const focusIds = nodes
    .filter((n) => !impactSets || n.data.isRoot || n.data.emphasis === "impacted")
    .map((n) => n.id)
    .sort();
  const focusKey = focusIds.join(",");
  const root = nodes.find((n) => n.data.isRoot);
  const rootCentre = root && !impactSets ? root.position.y + NODE_HEIGHT / 2 : undefined;
  useEffect(() => {
    if (!focusKey) return;
    const ids = focusKey.split(",").map((id) => ({ id }));
    // Wait a couple of frames so React Flow has measured a resized canvas.
    const t = setTimeout(async () => {
      await fitView({ nodes: ids, padding: FIT_PADDING, duration: 0, maxZoom: 1.1, minZoom: MIN_FIT_ZOOM });
      // Too tall to fit at a readable zoom: keep the root dataset vertically centred
      // (fitView alone centres the bounding box, which can push the root off screen).
      if (rootCentre !== undefined && getZoom() <= MIN_FIT_ZOOM + 0.01) {
        const { x, zoom } = getViewport();
        const width = canvasRef.current?.clientWidth ?? 0;
        await setCenter((width / 2 - x) / zoom, rootCentre, { zoom });
      }
    }, 80);
    return () => clearTimeout(t);
  }, [focusKey, panelOpen, rootCentre, fitView, getZoom, getViewport, setCenter]);

  if (error) {
    return <EmptyState title="Could not load lineage" description={(error as Error).message} />;
  }

  return (
    <div
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface lg:flex-row"
      style={{ height }}
    >
      <div ref={canvasRef} className="relative min-h-[420px] min-w-0 flex-1" data-testid="lineage-graph">
        {isLoading || !graph ? (
          <Skeleton className="absolute inset-4" />
        ) : (
          <ReactFlow<DatasetFlowNode, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            forceColorMode={theme}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            minZoom={0.2}
            maxZoom={1.75}
            proOptions={{ hideAttribution: true }}
            onNodeClick={(_, n) => setSelection({ kind: "node", id: n.id })}
            onEdgeClick={(_, e) => setSelection({ kind: "edge", id: e.id })}
            onPaneClick={() => setSelection(null)}
          >
            <Background gap={20} size={1} color="var(--grid)" />
            <Controls showInteractive={false} position="bottom-left" />
            {!panelOpen && (
              <MiniMap
                pannable
                style={{ width: 160, height: 110 }}
                zoomable
                position="bottom-right"
                nodeColor={(n) => ((n as DatasetFlowNode).data.isRoot ? "var(--accent)" : "var(--border-strong)")}
                maskColor="color-mix(in srgb, var(--bg) 70%, transparent)"
                className="!hidden !rounded-lg !border !border-border md:!block"
              />
            )}
            <Panel
              position="top-left"
              className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-surface p-1 shadow-sm"
            >
              <label htmlFor="lineage-depth" className="pl-1.5 text-xs text-muted">
                Depth
              </label>
              <Select
                id="lineage-depth"
                value={depth}
                onChange={(e) => changeDepth(Number(e.target.value))}
                className="h-7 py-0 text-xs"
              >
                {[1, 2, 3, 4, 6].map((d) => (
                  <option key={d} value={d}>
                    ±{d}
                  </option>
                ))}
              </Select>
              <span className="mx-0.5 h-5 w-px bg-border" aria-hidden />
              <Button
                size="sm"
                variant={impactOn ? "danger" : "ghost"}
                onClick={() => {
                  setImpactOn((v) => !v);
                  setSelection(null);
                }}
                aria-pressed={impactOn}
              >
                <Zap className="size-3.5" /> Impact analysis
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setToggles({})} title="Reset expand/collapse">
                <RotateCcw className="size-3.5" /> Reset
              </Button>
              {fullscreenHref && (
                <Link
                  href={fullscreenHref}
                  title="Open full screen"
                  aria-label="Open full screen"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"
                >
                  <Maximize2 className="size-3.5" />
                </Link>
              )}
              {loadingNode && <Spinner className="mx-1" />}
            </Panel>
            <Panel
              position="top-right"
              className="hidden rounded-lg border border-border bg-surface px-2.5 py-1.5 text-[11px] text-muted shadow-sm sm:block"
            >
              {nodes.length} datasets · {edges.length} edges
              {hiddenTotal > 0 && <> · use + on a node to expand</>}
              {base?.truncated && <span className="text-warning-text"> · truncated</span>}
            </Panel>
          </ReactFlow>
        )}
      </div>

      {panelOpen && (
        <aside className="w-full shrink-0 overflow-y-auto border-t border-border bg-surface lg:w-80 lg:border-l lg:border-t-0">
          {impactOn ? (
            <ImpactPanel
              report={impact.data}
              loading={impact.isFetching}
              columns={columns}
              column={impactColumn}
              onColumn={setImpactColumn}
              onClose={() => setImpactOn(false)}
            />
          ) : selectedNode ? (
            <div className="space-y-4 p-4">
              <PanelHeader title={selectedNode.title} onClose={() => setSelection(null)} />
              <p className="break-all font-mono text-xs text-muted">{selectedNode.urn}</p>
              <div className="flex flex-wrap gap-1.5">
                <QualityBadge status={selectedNode.quality_status} />
                {selectedNode.certified && <CertifiedBadge />}
                {selectedNode.has_pii && <PiiBadge />}
              </div>
              <dl className="grid grid-cols-2 gap-y-2 text-[13px]">
                <dt className="text-muted">Owner</dt>
                <dd>{selectedNode.owner_team}</dd>
                <dt className="text-muted">Domain</dt>
                <dd>{humanize(selectedNode.domain)}</dd>
                <dt className="text-muted">Upstream</dt>
                <dd className="tabular-nums">{selectedNode.upstream_count}</dd>
                <dt className="text-muted">Downstream</dt>
                <dd className="tabular-nums">{selectedNode.downstream_count}</dd>
              </dl>
              {selectedNode.columns.length > 0 && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">Columns</p>
                  <ul className="max-h-48 space-y-0.5 overflow-y-auto text-xs">
                    {selectedNode.columns.map((c) => (
                      <li key={c.name} className="flex justify-between gap-2">
                        <code className="truncate font-mono">{c.name}</code>
                        <span className="shrink-0 text-muted">{c.data_type}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex gap-2">
                <Link href={`/datasets/${selectedNode.id}`} className="flex-1">
                  <Button size="sm" className="w-full">
                    <ExternalLink className="size-3.5" /> Open
                  </Button>
                </Link>
                {selectedNode.id !== datasetId && (
                  <Link href={`/datasets/${selectedNode.id}?tab=lineage`} className="flex-1">
                    <Button size="sm" className="w-full">
                      <Crosshair className="size-3.5" /> Re-centre
                    </Button>
                  </Link>
                )}
              </div>
            </div>
          ) : selectedEdge && graph ? (
            <EdgePanel edge={selectedEdge} graphNodes={graph.nodes} onClose={() => setSelection(null)} />
          ) : null}
        </aside>
      )}
    </div>
  );
}

function PanelHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      <button onClick={onClose} className="rounded p-0.5 text-muted hover:bg-surface-2" aria-label="Close panel">
        <X className="size-4" />
      </button>
    </div>
  );
}

function EdgePanel({
  edge,
  graphNodes,
  onClose,
}: {
  edge: LineageEdge;
  graphNodes: Map<string, { title: string }>;
  onClose: () => void;
}) {
  return (
    <div className="space-y-4 p-4">
      <PanelHeader title="Lineage edge" onClose={onClose} />
      <div className="flex items-center gap-2 text-[13px]">
        <span className="truncate font-medium">{graphNodes.get(edge.source)?.title}</span>
        <ArrowRight className="size-3.5 shrink-0 text-muted" />
        <span className="truncate font-medium">{graphNodes.get(edge.target)?.title}</span>
      </div>
      {edge.transformation && (
        <p className="text-[13px] text-muted">
          Transformation: <span className="text-fg">{edge.transformation}</span>
        </p>
      )}
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">Column lineage</p>
        {edge.column_mappings.length ? (
          <table className="w-full text-xs">
            <tbody>
              {edge.column_mappings.map((m, i) => (
                <tr key={i} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5 font-mono">{m.source_column}</td>
                  <td className="px-1 text-muted">→</td>
                  <td className="py-1.5 font-mono">{m.target_column}</td>
                  <td className="py-1.5 pl-2 text-right text-muted">{m.transform}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-xs text-muted">No column mappings recorded for this edge.</p>
        )}
      </div>
    </div>
  );
}

function ImpactPanel({
  report,
  loading,
  columns,
  column,
  onColumn,
  onClose,
}: {
  report: ImpactReport | undefined;
  loading: boolean;
  columns: string[];
  column: string;
  onColumn: (c: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="space-y-4 p-4" data-testid="impact-panel">
      <PanelHeader title="Impact analysis" onClose={onClose} />
      <div>
        <label htmlFor="impact-column" className="mb-1 block text-xs text-muted">
          If this changes…
        </label>
        <Select id="impact-column" value={column} onChange={(e) => onColumn(e.target.value)} className="w-full">
          <option value="">The whole dataset</option>
          {columns.map((c) => (
            <option key={c} value={c}>
              Column: {c}
            </option>
          ))}
        </Select>
      </div>
      {!report ? (
        <Skeleton className="h-40" />
      ) : (
        <div className={cn("space-y-4 transition-opacity", loading && "opacity-60")}>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              { label: "Datasets", value: report.total },
              { label: "Certified", value: report.certified_impacted },
              { label: "Max hops", value: report.max_depth },
            ].map((s) => (
              <div key={s.label} className="rounded-lg bg-surface-2 px-2 py-2">
                <p className="text-lg font-semibold">{s.value}</p>
                <p className="text-[11px] text-muted">{s.label}</p>
              </div>
            ))}
          </div>
          {report.total === 0 ? (
            <p className="text-[13px] text-muted">Nothing downstream depends on this{column ? " column" : ""}.</p>
          ) : (
            <>
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">Teams to notify</p>
                <BarList compact rows={report.teams.map((t) => ({ key: t.team, label: t.team, value: t.count }))} />
              </div>
              {report.dashboards.length > 0 && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">
                    Dashboards affected
                  </p>
                  <ul className="space-y-1 text-[13px]">
                    {report.dashboards.map((d) => (
                      <li key={d.id}>
                        <Link href={`/dashboards/${d.id}`} className="text-accent-text hover:underline">
                          {d.name}
                        </Link>
                        <span className="text-muted">
                          {" "}
                          · {d.tiles} tile{d.tiles === 1 ? "" : "s"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div>
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">Downstream datasets</p>
                <ul className="space-y-1.5">
                  {report.datasets.map((d) => (
                    <li key={d.id} className="text-[13px]">
                      <Link href={`/datasets/${d.id}`} className="font-medium hover:text-accent-text">
                        {d.title}
                      </Link>
                      <span className="text-xs text-muted">
                        {" "}
                        · hop {d.depth} · {d.owner_team}
                        {d.columns.length > 0 && <> · {d.columns.join(", ")}</>}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
