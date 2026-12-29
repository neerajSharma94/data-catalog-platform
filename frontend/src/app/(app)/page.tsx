"use client";

import { ArrowRight, ClipboardCheck, Clock, Plus, Sparkles } from "lucide-react";
import Link from "next/link";

import { BarList, StatTile } from "@/components/charts/figures";
import { DatasetRow } from "@/components/datasets/dataset-row";
import { PageHeader } from "@/components/ui/page-header";
import { Button, Card, CardHeader, Skeleton } from "@/components/ui/primitives";
import { useAuth } from "@/lib/auth";
import { humanize } from "@/lib/format";
import { useOverview, useSavedSearches } from "@/lib/queries";
import { useRecent } from "@/lib/recent";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export default function HomePage() {
  const { user, hasRole } = useAuth();
  const { data, isLoading } = useOverview();
  const saved = useSavedSearches();
  const recent = useRecent();

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${user?.full_name.split(" ")[0]}`}
        description="What's happening across the data catalogue today."
        actions={
          hasRole("steward") && (
            <Link href="/datasets/new">
              <Button variant="primary">
                <Plus className="size-4" /> Register dataset
              </Button>
            </Link>
          )
        }
      />

      <section aria-label="Catalogue health" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {isLoading || !data ? (
          Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[98px] rounded-xl" />)
        ) : (
          <>
            <StatTile
              label="Datasets"
              value={data.datasets}
              context={`${data.domains.length} domains`}
              href="/search"
            />
            <StatTile
              label="Certified"
              value={data.certified}
              context={`${Math.round((data.certified / Math.max(1, data.datasets)) * 100)}% of catalogue`}
              href="/search?certified=true"
            />
            <StatTile label="Contain PII" value={data.with_pii} context="Access-controlled" href="/search?pii=true" />
            <StatTile
              label="Stale"
              value={data.stale}
              context={data.stale ? "Missed refresh SLA" : "All on schedule"}
              tone={data.stale ? "warning" : undefined}
            />
            <StatTile
              label="Failing quality"
              value={data.failing_quality}
              context={data.failing_quality ? "Needs attention" : "All checks passing"}
              tone={data.failing_quality ? "critical" : undefined}
              href="/quality"
            />
            <StatTile label="Lineage edges" value={data.lineage_edges} context="Across all domains" />
          </>
        )}
      </section>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1fr_380px] [&>*]:min-w-0">
        <Card>
          <CardHeader
            title="Recently updated"
            description="Latest changes to dataset metadata, schemas and certification"
            action={
              <Link
                href="/search?sort=updated"
                className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[13px] text-accent-text hover:underline"
              >
                View all <ArrowRight className="size-3.5" />
              </Link>
            }
          />
          <div className="divide-y divide-border border-t border-border">
            {isLoading &&
              Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="px-5 py-3">
                  <Skeleton className="h-9" />
                </div>
              ))}
            {data?.recently_updated.map((d) => (
              <DatasetRow key={d.id} dataset={d} />
            ))}
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Datasets by domain" description="Count of registered datasets · certified" />
            <div className="px-5 pb-5">
              {data ? (
                <BarList
                  rows={data.domains.map((d) => ({
                    key: d.domain,
                    label: humanize(d.domain),
                    value: d.datasets,
                    detail: `${d.certified} cert.`,
                  }))}
                  hrefFor={(k) => `/search?domain=${encodeURIComponent(k)}`}
                />
              ) : (
                <Skeleton className="h-56" />
              )}
            </div>
          </Card>

          {data && data.pending_access_requests > 0 && (
            <Link href={hasRole("steward") ? "/access-requests?scope=inbox" : "/access-requests"} className="block">
              <Card className="flex items-center gap-3 px-5 py-4 transition-colors hover:border-accent">
                <span className="rounded-lg bg-accent-soft p-2 text-accent-text">
                  <ClipboardCheck className="size-5" />
                </span>
                <div className="flex-1">
                  <p className="text-sm font-medium">
                    {data.pending_access_requests} pending access request{data.pending_access_requests === 1 ? "" : "s"}
                  </p>
                  <p className="text-xs text-muted">
                    {hasRole("steward") ? "Waiting for your team's decision" : "Waiting for a steward's decision"}
                  </p>
                </div>
                <ArrowRight className="size-4 text-muted" />
              </Card>
            </Link>
          )}

          <Card>
            <CardHeader title="Jump back in" />
            <div className="space-y-4 px-5 pb-5">
              {recent.length > 0 && (
                <div>
                  <p className="mb-1.5 flex items-center gap-1 text-xs font-medium text-subtle">
                    <Clock className="size-3" /> Recently viewed
                  </p>
                  <ul className="space-y-1">
                    {recent.slice(0, 4).map((r) => (
                      <li key={r.id}>
                        <Link
                          href={`/datasets/${r.id}`}
                          className="block truncate text-[13px] text-fg hover:text-accent-text"
                        >
                          {r.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div>
                <p className="mb-1.5 flex items-center gap-1 text-xs font-medium text-subtle">
                  <Sparkles className="size-3" /> Saved searches
                </p>
                {(saved.data ?? []).length === 0 ? (
                  <p className="text-[13px] text-muted">Save a search to get alerts when new datasets match.</p>
                ) : (
                  <ul className="space-y-1">
                    {saved.data?.slice(0, 4).map((s) => (
                      <li key={s.id} className="flex items-center justify-between gap-2">
                        <Link href={s.link} className="truncate text-[13px] text-fg hover:text-accent-text">
                          {s.name}
                        </Link>
                        {s.alert_enabled && <span className="text-[11px] text-subtle">alerts on</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
