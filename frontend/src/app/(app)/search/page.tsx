"use client";

import { Bell, BookmarkPlus, GitBranch, Search as SearchIcon, SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { toast } from "sonner";

import { FACET_ORDER, FacetGroup, facetValueLabel } from "@/components/search/facets";
import { CertifiedBadge, DatasetTypeIcon, PiiBadge, QualityBadge } from "@/components/ui/badges";
import { Highlight } from "@/components/ui/highlight";
import { Dialog } from "@/components/ui/overlays";
import { Button, Card, EmptyState, Input, Label, Pagination, Select, Skeleton } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { cn, formatCompact, humanize, timeAgo } from "@/lib/format";
import { qk, useApiMutation, useSearch, useTeams } from "@/lib/queries";
import type { SearchHit } from "@/lib/types";

const SORTS = [
  { value: "relevance", label: "Relevance" },
  { value: "popularity", label: "Most used downstream" },
  { value: "updated", label: "Recently updated" },
  { value: "name", label: "Name (A–Z)" },
  { value: "rows", label: "Largest" },
];

function useSearchState() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const state = useMemo(() => {
    const filters: Record<string, string[]> = {};
    FACET_ORDER.forEach((f) => {
      const values = params.getAll(f);
      if (values.length) filters[f] = values;
    });
    return {
      q: params.get("q") ?? "",
      sort: params.get("sort") ?? "relevance",
      page: Number(params.get("page") ?? 1) || 1,
      filters,
    };
  }, [params]);

  const update = (next: Partial<typeof state>) => {
    const merged = { ...state, page: 1, ...next };
    const sp = new URLSearchParams();
    if (merged.q) sp.set("q", merged.q);
    if (merged.sort !== "relevance") sp.set("sort", merged.sort);
    if (merged.page > 1) sp.set("page", String(merged.page));
    Object.entries(merged.filters).forEach(([k, vs]) => vs.forEach((v) => sp.append(k, v)));
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  return [state, update] as const;
}

function ResultCard({ hit, teamNames }: { hit: SearchHit; teamNames: Record<string, string> }) {
  const hl = hit.highlights;
  const snippet = hl.description?.[0];
  const matchedColumns = hl.column_names ?? [];
  return (
    <li>
      <Link
        href={`/datasets/${hit.id}`}
        className="group block rounded-xl border border-border bg-surface px-5 py-4 transition-colors hover:border-border-strong hover:shadow-sm"
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted">
            <DatasetTypeIcon type={hit.dataset_type} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="text-[15px] font-semibold text-fg group-hover:text-accent-text">
                <Highlight html={hl.title?.[0] ?? escapeHtml(hit.title)} />
              </h3>
              {hit.certified && <CertifiedBadge />}
              {hit.has_pii && <PiiBadge />}
              <QualityBadge status={hit.quality_status} />
            </div>
            <p className="mt-0.5 truncate font-mono text-xs text-muted">
              <Highlight html={hl.name ? hit.urn.replace(hit.name, hl.name[0]) : escapeHtml(hit.urn)} />
            </p>
            <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-muted">
              {snippet ? <Highlight html={snippet} /> : hit.description.slice(0, 220)}
            </p>
            {matchedColumns.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-subtle">Matching columns</span>
                {matchedColumns.map((c) => (
                  <code key={c} className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-fg">
                    <Highlight html={c} />
                  </code>
                ))}
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
              <span>{teamNames[hit.owner_team] ?? hit.owner_team_name}</span>
              <span>{humanize(hit.domain)}</span>
              <span>
                {hit.row_count !== null ? `${formatCompact(hit.row_count)} rows` : humanize(hit.dataset_type)}
              </span>
              {hit.downstream_count > 0 && (
                <span className="flex items-center gap-1">
                  <GitBranch className="size-3" /> {hit.downstream_count} downstream
                </span>
              )}
              <span>Updated {timeAgo(hit.updated_at)}</span>
              {hit.tags.slice(0, 4).map((t) => (
                <span key={t} className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px]">
                  #{t}
                </span>
              ))}
            </div>
          </div>
        </div>
      </Link>
    </li>
  );
}

function SearchForm({
  initial,
  onSubmit,
  onSave,
  onFilters,
}: {
  initial: string;
  onSubmit: (q: string) => void;
  onSave: () => void;
  onFilters: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <form
      className="mb-5 flex flex-col gap-3 sm:flex-row"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(draft.trim());
      }}
    >
      <div className="relative flex-1">
        <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Search by name, description, column or tag. Typos are fine."
          className="h-11 pl-10 text-[15px]"
          aria-label="Search query"
        />
      </div>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" className="h-11 px-5">
          Search
        </Button>
        <Button type="button" className="h-11" onClick={onSave}>
          <BookmarkPlus className="size-4" /> Save
        </Button>
        <Button type="button" className="h-11 lg:hidden" onClick={onFilters}>
          <SlidersHorizontal className="size-4" /> Filters
        </Button>
      </div>
    </form>
  );
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function SearchView() {
  const [state, update] = useSearchState();
  const [saveOpen, setSaveOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { data, isLoading, isFetching, error } = useSearch(state);
  const teams = useTeams();
  const teamNames = useMemo(() => Object.fromEntries((teams.data ?? []).map((t) => [t.slug, t.name])), [teams.data]);

  const toggle = (facet: string, value: string) => {
    const current = state.filters[facet] ?? [];
    const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
    const filters = { ...state.filters, [facet]: next };
    if (!next.length) delete filters[facet];
    update({ filters });
  };

  const activeChips = Object.entries(state.filters).flatMap(([f, vs]) => vs.map((v) => ({ f, v })));

  const facetPanel = (
    <div className="space-y-4">
      {FACET_ORDER.map((f) => (
        <FacetGroup
          key={f}
          facet={f}
          values={data?.facets[f] ?? []}
          selected={state.filters[f] ?? []}
          onToggle={(v) => toggle(f, v)}
          teamNames={teamNames}
        />
      ))}
    </div>
  );

  return (
    <>
      <SearchForm
        key={state.q}
        initial={state.q}
        onSubmit={(q) => update({ q, sort: q ? "relevance" : state.sort })}
        onSave={() => setSaveOpen(true)}
        onFilters={() => setFiltersOpen(true)}
      />

      <div className="grid gap-6 lg:grid-cols-[240px_1fr] [&>*]:min-w-0">
        <aside className="hidden lg:block" aria-label="Filters">
          {facetPanel}
        </aside>

        <section aria-label="Results" className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[13px] text-muted" aria-live="polite">
              {data ? (
                <>
                  <span className="font-semibold text-fg">{data.total.toLocaleString()}</span> dataset
                  {data.total === 1 ? "" : "s"}
                  {state.q && (
                    <>
                      {" "}
                      for “<span className="text-fg">{state.q}</span>”
                    </>
                  )}
                  <span className="text-subtle"> · {data.took_ms} ms</span>
                </>
              ) : (
                " "
              )}
            </p>
            <label className="flex items-center gap-2 text-[13px] text-muted">
              Sort
              <Select value={state.sort} onChange={(e) => update({ sort: e.target.value })} className="h-8">
                {SORTS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </label>
          </div>

          {activeChips.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {activeChips.map(({ f, v }) => (
                <button
                  key={`${f}:${v}`}
                  onClick={() => toggle(f, v)}
                  className="flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-fg hover:border-border-strong"
                >
                  {facetValueLabel(f, v, teamNames)} <X className="size-3 text-muted" aria-label="Remove filter" />
                </button>
              ))}
              <button onClick={() => update({ filters: {} })} className="px-1 text-xs text-accent-text hover:underline">
                Clear all
              </button>
            </div>
          )}

          {data?.did_you_mean && (
            <p className="mb-3 text-[13px] text-muted">
              Did you mean{" "}
              <button
                className="font-medium text-accent-text hover:underline"
                onClick={() => update({ q: data.did_you_mean ?? "" })}
              >
                {data.did_you_mean}
              </button>
              ?
            </p>
          )}

          {error && (
            <Card>
              <EmptyState title="Search is unavailable" description={(error as Error).message} />
            </Card>
          )}

          {isLoading ? (
            <div className="space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-32 rounded-xl" />
              ))}
            </div>
          ) : data && data.items.length === 0 ? (
            <Card>
              <EmptyState
                icon={<SearchIcon className="size-5" />}
                title="No datasets match"
                description="Try fewer filters or a broader term. Search already tolerates typos."
                action={<Button onClick={() => update({ q: "", filters: {} })}>Reset search</Button>}
              />
            </Card>
          ) : (
            <ul className={cn("space-y-3 transition-opacity", isFetching && "opacity-70")}>
              {data?.items.map((hit) => (
                <ResultCard key={hit.id} hit={hit} teamNames={teamNames} />
              ))}
            </ul>
          )}
          {data && (
            <div className="mt-5">
              <Pagination page={state.page} size={data.size} total={data.total} onChange={(page) => update({ page })} />
            </div>
          )}
        </section>
      </div>

      <Dialog open={filtersOpen} onOpenChange={setFiltersOpen} title="Filters">
        {facetPanel}
      </Dialog>
      {saveOpen && <SaveSearchDialog onClose={() => setSaveOpen(false)} q={state.q} filters={state.filters} />}
    </>
  );
}

function SaveSearchDialog({
  onClose,
  q,
  filters,
}: {
  onClose: () => void;
  q: string;
  filters: Record<string, string[]>;
}) {
  const [name, setName] = useState(q ? `“${q}”` : "My search");
  const [alerts, setAlerts] = useState(true);
  const save = useApiMutation(
    () => api("/saved-searches", { method: "POST", body: { name, query: q, filters, alert_enabled: alerts } }),
    [qk.saved],
  );
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Save this search"
      description="Re-run it from the home page, and optionally get notified when new datasets match."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() =>
              save.mutate(undefined, {
                onSuccess: () => {
                  toast.success("Search saved");
                  onClose();
                },
              })
            }
          >
            Save search
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <Label htmlFor="saved-name">Name</Label>
          <Input id="saved-name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <label className="flex items-start gap-2.5 text-[13px]">
          <input
            type="checkbox"
            checked={alerts}
            onChange={(e) => setAlerts(e.target.checked)}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span>
            <span className="flex items-center gap-1 font-medium">
              <Bell className="size-3.5" /> Alert me about new matches
            </span>
            <span className="text-muted">Checked every few minutes; you&apos;ll get an in-app notification.</span>
          </span>
        </label>
      </div>
    </Dialog>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
      <SearchView />
    </Suspense>
  );
}
