"use client";

import { LayoutDashboard, Plus, Users } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badges";
import { Dialog } from "@/components/ui/overlays";
import { PageHeader } from "@/components/ui/page-header";
import { Avatar, Button, Card, EmptyState, Field, Input, Skeleton, Textarea } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { qk, useApiMutation, useDashboards } from "@/lib/queries";
import type { Dashboard } from "@/lib/types";

function NewDashboardDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [shared, setShared] = useState(true);
  const create = useApiMutation(
    () => api<Dashboard>("/dashboards", { method: "POST", body: { name, description, is_shared: shared } }),
    [qk.dashboards],
  );
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New dashboard"
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!name.trim()}
            loading={create.isPending}
            onClick={() =>
              create.mutate(undefined, {
                onSuccess: (d) => {
                  toast.success("Dashboard created");
                  router.push(`/dashboards/${d.id}`);
                },
              })
            }
          >
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" htmlFor="dash-name">
          <Input id="dash-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="Description" htmlFor="dash-desc">
          <Textarea id="dash-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <label className="flex items-start gap-2.5 text-[13px]">
          <input
            type="checkbox"
            checked={shared}
            onChange={(e) => setShared(e.target.checked)}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span>
            <span className="font-medium">Share with everyone</span>
            <span className="block text-muted">Others can view it and arrange their own personal layout.</span>
          </span>
        </label>
      </div>
    </Dialog>
  );
}

function DashboardsView() {
  const { data, isLoading } = useDashboards();
  const params = useSearchParams();
  const router = useRouter();
  const [openState, setOpenState] = useState(false);
  // ?new=1 (from the command palette) opens the dialog; closing it clears the param.
  const open = openState || params.get("new") === "1";
  const setOpen = (o: boolean) => {
    setOpenState(o);
    if (!o && params.get("new")) router.replace("/dashboards");
  };

  return (
    <>
      <PageHeader
        title="Dashboards"
        description="Track the datasets you care about. Drag and resize tiles; your layout is saved for you."
        actions={
          <Button variant="primary" onClick={() => setOpen(true)}>
            <Plus className="size-4" /> New dashboard
          </Button>
        }
      />
      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-40 rounded-xl" />
          ))}
        </div>
      ) : !data?.length ? (
        <Card>
          <EmptyState
            icon={<LayoutDashboard className="size-5" />}
            title="No dashboards yet"
            description="Create one to chart dataset volumes and freshness side by side."
            action={<Button onClick={() => setOpen(true)}>New dashboard</Button>}
          />
        </Card>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.map((d) => (
            <li key={d.id}>
              <Link
                href={`/dashboards/${d.id}`}
                className="flex h-full flex-col rounded-xl border border-border bg-surface p-5 transition-colors hover:border-border-strong hover:shadow-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="flex size-9 items-center justify-center rounded-lg bg-accent-soft text-accent-text">
                    <LayoutDashboard className="size-4" />
                  </span>
                  <div className="flex gap-1.5">
                    {d.is_shared && (
                      <Badge>
                        <Users className="size-3" /> Shared
                      </Badge>
                    )}
                    {d.is_owner && <Badge tone="accent">Yours</Badge>}
                  </div>
                </div>
                <h2 className="mt-3 text-[15px] font-semibold text-fg">{d.name}</h2>
                <p className="mt-1 line-clamp-2 flex-1 text-[13px] text-muted">{d.description || "No description"}</p>
                <div className="mt-4 flex items-center gap-2 text-xs text-muted">
                  <Avatar name={d.owner.full_name} />
                  <span className="truncate">{d.owner.full_name}</span>
                  <span className="ml-auto shrink-0">
                    {d.tile_count} tiles · {timeAgo(d.updated_at)}
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <NewDashboardDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

export default function DashboardsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-40 rounded-xl" />}>
      <DashboardsView />
    </Suspense>
  );
}
