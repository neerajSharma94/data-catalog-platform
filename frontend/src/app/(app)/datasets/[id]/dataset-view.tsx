"use client";

import { BadgeCheck, ChevronRight, Copy, KeyRound, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { toast } from "sonner";

import { AccessTab, RequestAccessForm } from "@/components/datasets/access-tab";
import { DatasetFields, parseTags, type DatasetFormValues } from "@/components/datasets/dataset-form";
import { HistoryTab } from "@/components/datasets/history-tab";
import { OverviewTab } from "@/components/datasets/overview-tab";
import { QualityTab } from "@/components/datasets/quality-tab";
import { SchemaTab } from "@/components/datasets/schema-tab";
import { LineageExplorer } from "@/components/lineage/lineage-explorer";
import { CertifiedBadge, DatasetTypeIcon, FreshnessBadge, PiiBadge, QualityBadge } from "@/components/ui/badges";
import { Dialog, Menu, TabPanel, Tabs } from "@/components/ui/overlays";
import { Button, Card, EmptyState, Skeleton } from "@/components/ui/primitives";
import { ApiError, api } from "@/lib/api";
import { humanize } from "@/lib/format";
import { qk, useApiMutation, useDataset } from "@/lib/queries";
import { pushRecent } from "@/lib/recent";
import { useRouteId } from "@/lib/route-id";
import type { Dataset } from "@/lib/types";

const TABS = ["overview", "schema", "lineage", "quality", "history", "access"] as const;
type Tab = (typeof TABS)[number];

function DatasetView() {
  const id = useRouteId();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tabParam = params.get("tab") as Tab | null;
  const tab: Tab = tabParam && TABS.includes(tabParam) ? tabParam : "overview";
  const { data: dataset, isLoading, error } = useDataset(id);
  const [editOpen, setEditOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);

  useEffect(() => {
    if (dataset) {
      pushRecent({ id: dataset.id, title: dataset.title, urn: dataset.urn });
      document.title = `${dataset.title} · Data Catalog`;
    }
  }, [dataset]);

  const certify = useApiMutation(
    (certified: boolean) => api(`/datasets/${id}/certification`, { method: "POST", body: { certified } }),
    [qk.dataset(id), qk.history(id), qk.overview],
  );
  const remove = useApiMutation(() => api(`/datasets/${id}`, { method: "DELETE" }), [qk.overview]);

  if (error) {
    const notFound = error instanceof ApiError && error.status === 404;
    return (
      <Card>
        <EmptyState
          title={notFound ? "Dataset not found" : "Could not load dataset"}
          description={notFound ? "It may have been deleted or the link is wrong." : error.message}
          action={
            <Link href="/search">
              <Button>Back to search</Button>
            </Link>
          }
        />
      </Card>
    );
  }
  if (isLoading || !dataset) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-10 w-96" />
        <Skeleton className="h-96 rounded-xl" />
      </div>
    );
  }

  const setTab = (t: string) => {
    const sp = new URLSearchParams(params.toString());
    if (t === "overview") sp.delete("tab");
    else sp.set("tab", t);
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const isOwnerTeam = dataset.permissions.can_edit;

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 flex items-center gap-1 text-[13px] text-muted">
        <Link href="/search" className="hover:text-fg">
          Datasets
        </Link>
        <ChevronRight className="size-3.5" />
        <Link href={`/search?domain=${dataset.domain}`} className="hover:text-fg">
          {humanize(dataset.domain)}
        </Link>
        <ChevronRight className="size-3.5" />
        <span className="truncate text-fg">{dataset.title}</span>
      </nav>

      <header className="mb-5 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 gap-3.5">
          <span className="mt-0.5 hidden size-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-text sm:flex">
            <DatasetTypeIcon type={dataset.dataset_type} className="size-5" />
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">{dataset.title}</h1>
            <button
              onClick={() => {
                void navigator.clipboard.writeText(dataset.urn);
                toast.success("URN copied");
              }}
              className="group mt-1 flex max-w-full items-center gap-1.5 font-mono text-xs text-muted hover:text-fg"
              title="Copy URN"
            >
              <span className="truncate">{dataset.urn}</span>
              <Copy className="size-3 shrink-0 opacity-0 group-hover:opacity-100" />
            </button>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {dataset.certified && <CertifiedBadge />}
              <QualityBadge status={dataset.quality_status} />
              <FreshnessBadge status={dataset.freshness_status} />
              {dataset.has_pii && <PiiBadge />}
              <span className="ml-1 text-xs text-muted">
                Owned by <span className="font-medium text-fg">{dataset.owner_team.name}</span>
              </span>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {!isOwnerTeam && !dataset.open_access_request && (
            <Button onClick={() => setRequestOpen(true)}>
              <KeyRound className="size-4" /> Request access
            </Button>
          )}
          {dataset.open_access_request && (
            <Link href="/access-requests">
              <Button variant="ghost">Request pending</Button>
            </Link>
          )}
          {dataset.permissions.can_certify && (
            <Button
              loading={certify.isPending}
              onClick={() =>
                certify.mutate(!dataset.certified, {
                  onSuccess: () => toast.success(dataset.certified ? "Certification removed" : "Dataset certified"),
                })
              }
            >
              <BadgeCheck className="size-4" /> {dataset.certified ? "Remove certification" : "Certify"}
            </Button>
          )}
          {dataset.permissions.can_edit && (
            <Button variant="primary" onClick={() => setEditOpen(true)}>
              <Pencil className="size-4" /> Edit
            </Button>
          )}
          {dataset.permissions.can_delete && (
            <Menu
              trigger={
                <Button variant="ghost" aria-label="More actions">
                  <MoreHorizontal className="size-4" />
                </Button>
              }
              items={[
                {
                  label: "Delete dataset",
                  danger: true,
                  icon: <Trash2 className="size-3.5" />,
                  onSelect: () => {
                    if (confirm(`Delete ${dataset.title}? Lineage edges and checks are removed too.`)) {
                      remove.mutate(undefined, {
                        onSuccess: () => {
                          toast.success("Dataset deleted");
                          router.push("/search");
                        },
                      });
                    }
                  },
                },
              ]}
            />
          )}
        </div>
      </header>

      <Tabs
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: "overview", label: "Overview" },
          { value: "schema", label: "Schema", count: dataset.columns.length },
          { value: "lineage", label: "Lineage", count: dataset.upstream_count + dataset.downstream_count },
          { value: "quality", label: "Quality" },
          { value: "history", label: "History", count: dataset.version },
          { value: "access", label: "Access" },
        ]}
      >
        <div className="pt-5">
          <TabPanel value="overview">
            <OverviewTab dataset={dataset} />
          </TabPanel>
          <TabPanel value="schema">
            <SchemaTab key={dataset.version} dataset={dataset} />
          </TabPanel>
          <TabPanel value="lineage">
            <LineageExplorer
              datasetId={dataset.id}
              columns={dataset.columns.map((c) => c.name)}
              height="min(72vh, 720px)"
              fullscreenHref={`/datasets/${dataset.id}/lineage`}
            />
          </TabPanel>
          <TabPanel value="quality">
            <QualityTab dataset={dataset} />
          </TabPanel>
          <TabPanel value="history">
            <HistoryTab datasetId={dataset.id} />
          </TabPanel>
          <TabPanel value="access">
            <AccessTab dataset={dataset} />
          </TabPanel>
        </div>
      </Tabs>

      {editOpen && <EditDatasetDialog dataset={dataset} onClose={() => setEditOpen(false)} />}
      <Dialog
        open={requestOpen}
        onOpenChange={setRequestOpen}
        title={`Request access to ${dataset.title}`}
        description={`${dataset.owner_team.name} stewards will review your request.`}
      >
        <RequestAccessForm dataset={dataset} onDone={() => setRequestOpen(false)} />
      </Dialog>
    </>
  );
}

function EditDatasetDialog({ dataset, onClose }: { dataset: Dataset; onClose: () => void }) {
  const [values, setValues] = useState<DatasetFormValues>({
    name: dataset.name,
    source_system: dataset.source_system,
    title: dataset.title,
    description: dataset.description,
    domain: dataset.domain,
    tags: dataset.tags.join(", "),
    dataset_type: dataset.dataset_type,
    update_frequency: dataset.update_frequency,
    owner_team_id: dataset.owner_team.id,
    columns: dataset.columns,
  });
  const save = useApiMutation(() => {
    const body: Record<string, unknown> = {
      expected_version: dataset.version,
      title: values.title,
      description: values.description,
      domain: values.domain,
      tags: parseTags(values.tags),
      dataset_type: values.dataset_type,
      update_frequency: values.update_frequency,
    };
    if (values.owner_team_id !== dataset.owner_team.id) body.owner_team_id = values.owner_team_id;
    return api<Dataset>(`/datasets/${dataset.id}`, { method: "PATCH", body });
  }, [qk.dataset(dataset.id), qk.history(dataset.id), ["search"]]);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Edit dataset"
      description={`Changes are versioned (currently v${dataset.version}) and visible in History.`}
      wide
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() =>
              save.mutate(undefined, {
                onSuccess: () => {
                  toast.success("Dataset updated");
                  onClose();
                },
              })
            }
          >
            Save changes
          </Button>
        </>
      }
    >
      <DatasetFields values={values} onChange={(p) => setValues((v) => ({ ...v, ...p }))} mode="edit" />
    </Dialog>
  );
}

export function DatasetPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
      <DatasetView />
    </Suspense>
  );
}
