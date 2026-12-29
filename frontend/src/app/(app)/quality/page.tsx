"use client";

import { ShieldCheck } from "lucide-react";
import Link from "next/link";

import { StatTile, StatusBar } from "@/components/charts/figures";
import { MetricChart } from "@/components/charts/metric-chart";
import { Badge, CheckBadge } from "@/components/ui/badges";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardHeader, EmptyState, Skeleton } from "@/components/ui/primitives";
import { formatDateTime, humanize, timeAgo } from "@/lib/format";
import { useQualityOverview } from "@/lib/queries";

export default function QualityPage() {
  const { data, isLoading } = useQualityOverview();
  const counts = data?.datasets_by_status;
  const monitored = counts ? counts.healthy + counts.warning + counts.failing : 0;

  return (
    <>
      <PageHeader
        title="Data quality"
        description="Freshness, volume, null-rate and schema-drift checks run every 15 minutes."
      />
      {isLoading || !data || !counts ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Checks configured" value={data.checks_total} context={`${monitored} datasets monitored`} />
            <StatTile
              label="Healthy datasets"
              value={counts.healthy}
              context={`${Math.round((counts.healthy / Math.max(1, monitored)) * 100)}% of monitored`}
            />
            <StatTile
              label="Warnings"
              value={counts.warning}
              tone={counts.warning ? "warning" : undefined}
              context={counts.warning ? "Non-critical checks failing" : "None"}
            />
            <StatTile
              label="Failing"
              value={counts.failing}
              tone={counts.failing ? "critical" : undefined}
              context={counts.failing ? "Critical checks failing" : "None"}
              href={counts.failing ? "/search?quality=failing" : undefined}
            />
          </div>
          <div className="grid gap-5 xl:grid-cols-[1fr_1.4fr] [&>*]:min-w-0">
            <Card className="px-5 py-4">
              <p className="mb-1 text-sm font-semibold">Catalogue quality status</p>
              <p className="mb-4 text-[13px] text-muted">Every dataset, by the worst result of its latest checks.</p>
              <StatusBar counts={counts} />
            </Card>
            <Card>
              <CardHeader
                title="Checks not passing"
                description="Share of check runs that failed or warned, per day (last 30 days)"
              />
              <div className="px-4 pb-4">
                <MetricChart
                  kind="bar"
                  height={170}
                  unit="%"
                  formatValue={(v) => (Math.round(v * 10) / 10).toString()}
                  series={[
                    {
                      id: "bad",
                      label: "Failed or warned",
                      points: data.daily_runs.map((d) => {
                        const total = d.pass + d.warn + d.fail + d.error;
                        return { date: d.date, value: total ? ((d.fail + d.warn) / total) * 100 : 0 };
                      }),
                    },
                  ]}
                />
              </div>
            </Card>
          </div>
          <Card>
            <CardHeader title="Needs attention" description="Checks whose latest run failed or warned, worst first." />
            {data.attention.length === 0 ? (
              <EmptyState icon={<ShieldCheck className="size-5" />} title="All checks passing" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="border-y border-border text-left text-xs text-muted">
                      <th className="px-5 py-2 font-medium">Dataset</th>
                      <th className="px-3 py-2 font-medium">Check</th>
                      <th className="px-3 py-2 font-medium">Result</th>
                      <th className="px-5 py-2 text-right font-medium">Last run</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.attention.map((a) => (
                      <tr key={a.check_id} className="border-b border-border/60 last:border-0 hover:bg-surface-2/40">
                        <td className="px-5 py-2.5">
                          <Link
                            href={`/datasets/${a.dataset_id}?tab=quality`}
                            className="font-medium hover:text-accent-text"
                          >
                            {a.dataset_title}
                          </Link>
                          <p className="font-mono text-[11px] text-muted">{a.dataset_urn}</p>
                        </td>
                        <td className="px-3 py-2.5">
                          {a.name}
                          <p className="text-xs text-muted">{humanize(a.check_type)}</p>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <CheckBadge status={a.status} />
                            {a.severity === "critical" && <Badge>Critical</Badge>}
                          </div>
                        </td>
                        <td
                          className="whitespace-nowrap px-5 py-2.5 text-right text-xs text-muted"
                          title={formatDateTime(a.last_run_at)}
                        >
                          {timeAgo(a.last_run_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
