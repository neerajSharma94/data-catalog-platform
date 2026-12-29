"use client";

import { ExternalLink, Link2 } from "lucide-react";

import { MetricChart } from "@/components/charts/metric-chart";
import { Markdown } from "@/components/ui/markdown";
import { Skeleton } from "@/components/ui/primitives";
import { formatCompact, formatNumber } from "@/lib/format";
import { useDataset, useOverview, useSeries } from "@/lib/queries";
import type { Tile, TileConfig } from "@/lib/types";

const STAT_LABELS: Record<Extract<TileConfig, { kind: "stat" }>["stat"], string> = {
  datasets: "Datasets in the catalogue",
  certified: "Certified datasets",
  with_pii: "Datasets containing PII",
  stale: "Stale datasets",
  failing_quality: "Failing quality checks",
  lineage_edges: "Lineage edges",
  row_count: "Rows",
};

export const STAT_OPTIONS = Object.entries(STAT_LABELS).map(([value, label]) => ({ value, label }));

function ChartTile({ config }: { config: Extract<TileConfig, { kind: "chart" }> }) {
  const { data, isLoading, error } = useSeries(config.dataset_ids, config.metric, config.days);
  if (error) return <p className="text-xs text-critical-text">Could not load metrics.</p>;
  if (isLoading || !data) return <Skeleton className="h-full" />;
  // Colour follows the configured order, not the response order.
  const ordered = config.dataset_ids
    .map((id) => data.find((s) => s.dataset_id === id))
    .filter((s): s is NonNullable<typeof s> => !!s);
  const isLag = config.metric === "freshness_lag_hours";
  return (
    <MetricChart
      kind={config.chart}
      height={60}
      className="h-full"
      unit={isLag ? "h" : undefined}
      formatValue={isLag ? (v) => formatNumber(Math.round(v * 10) / 10) : (v) => formatCompact(v)}
      series={ordered.map((s) => ({ id: s.dataset_id, label: s.title, points: s.points }))}
    />
  );
}

function StatTileBody({ config, title }: { config: Extract<TileConfig, { kind: "stat" }>; title: string }) {
  const overview = useOverview();
  const dataset = useDataset(config.dataset_id ?? "");
  const usesDataset = config.stat === "row_count" && !!config.dataset_id;
  const value = usesDataset
    ? dataset.data?.row_count
    : overview.data
      ? config.stat === "row_count"
        ? null
        : overview.data[config.stat]
      : undefined;
  const loading = usesDataset ? dataset.isLoading : overview.isLoading;
  return (
    <div className="flex h-full flex-col justify-end">
      {loading ? (
        <Skeleton className="h-10 w-24" />
      ) : (
        <p
          className="text-4xl font-semibold tracking-tight text-fg"
          title={value == null ? undefined : formatNumber(value)}
        >
          {formatCompact(value)}
        </p>
      )}
      {/* Skip the caption when the tile title already says the same thing. */}
      {(usesDataset || STAT_LABELS[config.stat].toLowerCase() !== title.toLowerCase()) && (
        <p className="mt-1 truncate text-[13px] text-muted">
          {usesDataset && dataset.data ? `Rows in ${dataset.data.title}` : STAT_LABELS[config.stat]}
        </p>
      )}
    </div>
  );
}

function LinkTile({ config }: { config: Extract<TileConfig, { kind: "link" }> }) {
  let host = config.url;
  try {
    host = new URL(config.url).host;
  } catch {
    /* keep raw */
  }
  return (
    <a
      href={config.url}
      target="_blank"
      rel="noreferrer noopener"
      className="group flex h-full flex-col justify-between rounded-lg"
    >
      <p className="line-clamp-3 text-[13px] text-muted">{config.description || "Open link"}</p>
      <span className="mt-2 flex items-center gap-1.5 text-[13px] font-medium text-accent-text group-hover:underline">
        <Link2 className="size-3.5" />
        <span className="truncate">{host}</span>
        <ExternalLink className="size-3 shrink-0" />
      </span>
    </a>
  );
}

export function TileBody({ tile }: { tile: Tile }) {
  const c = tile.config;
  switch (c.kind) {
    case "chart":
      return <ChartTile config={c} />;
    case "stat":
      return <StatTileBody config={c} title={tile.title} />;
    case "link":
      return <LinkTile config={c} />;
    case "markdown":
      return (
        <div className="h-full overflow-y-auto text-[13px]">
          <Markdown>{c.body}</Markdown>
        </div>
      );
  }
}
