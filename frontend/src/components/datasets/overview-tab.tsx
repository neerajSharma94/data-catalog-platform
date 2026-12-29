"use client";

import Link from "next/link";
import { useState } from "react";

import { MetricChart } from "@/components/charts/metric-chart";
import { FreshnessBadge } from "@/components/ui/badges";
import { Markdown } from "@/components/ui/markdown";
import { Card, CardHeader, Skeleton } from "@/components/ui/primitives";
import { formatCompact, formatDate, formatDateTime, formatNumber, humanize, timeAgo } from "@/lib/format";
import { useMetrics } from "@/lib/queries";
import type { Dataset } from "@/lib/types";

const RANGES = [30, 90] as const;

/** Freshness SLA in hours per update frequency (mirrors app/services/freshness.py). */
const SLA_HOURS: Record<string, number | null> = {
  realtime: 1,
  hourly: 3,
  daily: 36,
  weekly: 192,
  monthly: 792,
  ad_hoc: null,
};

export function OverviewTab({ dataset }: { dataset: Dataset }) {
  const [days, setDays] = useState<(typeof RANGES)[number]>(90);
  const metrics = useMetrics(dataset.id, days);
  const points = metrics.data ?? [];
  const sla = SLA_HOURS[dataset.update_frequency];

  const rangeToggle = (
    <div className="flex rounded-lg border border-border p-0.5 text-xs" role="group" aria-label="Time range">
      {RANGES.map((r) => (
        <button
          key={r}
          onClick={() => setDays(r)}
          aria-pressed={days === r}
          className={
            days === r
              ? "rounded-md bg-surface-2 px-2 py-0.5 font-medium text-fg"
              : "px-2 py-0.5 text-muted hover:text-fg"
          }
        >
          {r}d
        </button>
      ))}
    </div>
  );

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_320px] [&>*]:min-w-0">
      <div className="min-w-0 space-y-5">
        <Card>
          <div className="px-6 py-5">
            {dataset.description ? (
              <Markdown>{dataset.description}</Markdown>
            ) : (
              <p className="text-sm text-muted">No description yet.</p>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Row count" description="Daily snapshot from the warehouse" action={rangeToggle} />
          <div className="px-4 pb-4">
            {metrics.isLoading ? (
              <Skeleton className="h-[220px]" />
            ) : points.length ? (
              <MetricChart
                kind="area"
                series={[
                  {
                    id: "rows",
                    label: "Rows",
                    points: points.map((p) => ({ date: p.observed_on, value: p.row_count })),
                  },
                ]}
                formatValue={(v) => formatCompact(v)}
              />
            ) : (
              <p className="py-10 text-center text-sm text-muted">No metrics recorded yet.</p>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Freshness lag"
            description={
              sla
                ? `Hours since last refresh · SLA ${sla}h for ${humanize(dataset.update_frequency).toLowerCase()} data`
                : "Hours since last refresh"
            }
          />
          <div className="px-4 pb-4">
            {metrics.isLoading ? (
              <Skeleton className="h-[180px]" />
            ) : points.length ? (
              <MetricChart
                kind="line"
                height={180}
                unit="h"
                series={[
                  {
                    id: "lag",
                    label: "Freshness lag",
                    points: points.map((p) => ({ date: p.observed_on, value: p.freshness_lag_hours })),
                  },
                ]}
                reference={sla ? { value: sla, label: "SLA" } : undefined}
                formatValue={(v) => formatNumber(Math.round(v * 10) / 10)}
              />
            ) : (
              <p className="py-10 text-center text-sm text-muted">No metrics recorded yet.</p>
            )}
          </div>
        </Card>
      </div>

      <aside className="space-y-5">
        <Card>
          <dl className="divide-y divide-border text-[13px]">
            {[
              ["Owner", dataset.owner_team.name],
              [
                "Domain",
                <Link key="d" href={`/search?domain=${dataset.domain}`} className="text-accent-text hover:underline">
                  {humanize(dataset.domain)}
                </Link>,
              ],
              [
                "Source system",
                <code key="s" className="font-mono text-xs">
                  {dataset.source_system}
                </code>,
              ],
              ["Type", humanize(dataset.dataset_type)],
              ["Update frequency", humanize(dataset.update_frequency)],
              [
                "Freshness",
                <span key="f" className="flex items-center gap-1.5">
                  <FreshnessBadge status={dataset.freshness_status} />
                  <span title={formatDateTime(dataset.last_refreshed_at)}>{timeAgo(dataset.last_refreshed_at)}</span>
                </span>,
              ],
              ["Rows", dataset.row_count === null ? "—" : formatNumber(dataset.row_count)],
              ["Columns", dataset.columns.length],
              ["Lineage", `${dataset.upstream_count} upstream · ${dataset.downstream_count} downstream`],
              ["Version", `v${dataset.version}`],
              ["Registered", formatDate(dataset.created_at)],
              ...(dataset.certified && dataset.certified_by
                ? [["Certified by", `${dataset.certified_by.full_name}, ${formatDate(dataset.certified_at)}`]]
                : []),
            ].map(([k, v]) => (
              <div key={String(k)} className="flex items-start justify-between gap-4 px-4 py-2.5">
                <dt className="shrink-0 text-muted">{k}</dt>
                <dd className="min-w-0 text-right text-fg">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
        {dataset.tags.length > 0 && (
          <Card className="px-4 py-3.5">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">Tags</p>
            <div className="flex flex-wrap gap-1.5">
              {dataset.tags.map((t) => (
                <Link
                  key={t}
                  href={`/search?tags=${encodeURIComponent(t)}`}
                  className="rounded-md bg-surface-2 px-2 py-0.5 text-xs text-fg hover:bg-surface-3"
                >
                  #{t}
                </Link>
              ))}
            </div>
          </Card>
        )}
      </aside>
    </div>
  );
}
