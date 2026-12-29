"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Settings,
  Trash2,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import GridLayout, { useContainerWidth, verticalCompactor, type Layout } from "react-grid-layout";
import { toast } from "sonner";

import { TileEditor, type TileDraft } from "@/components/dashboards/tile-editor";
import { TileBody } from "@/components/dashboards/tiles";
import { Badge } from "@/components/ui/badges";
import { Dialog, Menu } from "@/components/ui/overlays";
import { Button, Card, EmptyState, Field, Input, Skeleton, Textarea } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { cn } from "@/lib/format";
import { qk, useApiMutation, useDashboard } from "@/lib/queries";
import { useRouteId } from "@/lib/route-id";
import type { Dashboard, LayoutItem, Tile } from "@/lib/types";

const COLS = 12;
const ROW_HEIGHT = 72;
const MARGIN = 16;
const MOBILE_BREAKPOINT = 768;

function pick(layout: Layout): LayoutItem[] {
  return layout.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
}

function TileFrame({
  tile,
  canEdit,
  draggable,
  onEdit,
  onDelete,
}: {
  tile: Tile;
  canEdit: boolean;
  draggable: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="group flex h-full flex-col overflow-hidden rounded-xl border border-border bg-surface">
      <div
        className={cn(
          "tile-handle flex items-center gap-1.5 px-4 pb-1 pt-3",
          draggable && "cursor-grab active:cursor-grabbing",
        )}
      >
        {draggable && (
          <GripVertical
            className="-ml-2 size-3.5 shrink-0 text-subtle opacity-0 transition-opacity group-hover:opacity-100"
            aria-hidden
          />
        )}
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg">{tile.title}</h2>
        {canEdit && (
          <div className="tile-action opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            <Menu
              trigger={
                <button
                  className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
                  aria-label={`Actions for ${tile.title}`}
                >
                  <MoreHorizontal className="size-4" />
                </button>
              }
              items={[
                { label: "Edit tile", icon: <Pencil className="size-3.5" />, onSelect: onEdit },
                { label: "Remove tile", icon: <Trash2 className="size-3.5" />, danger: true, onSelect: onDelete },
              ]}
            />
          </div>
        )}
      </div>
      <div className="tile-action min-h-0 flex-1 px-4 pb-3 pt-1">
        <TileBody tile={tile} />
      </div>
    </div>
  );
}

function SettingsDialog({ dashboard, onClose }: { dashboard: Dashboard; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(dashboard.name);
  const [description, setDescription] = useState(dashboard.description);
  const [shared, setShared] = useState(dashboard.is_shared);
  const save = useApiMutation(
    () => api(`/dashboards/${dashboard.id}`, { method: "PATCH", body: { name, description, is_shared: shared } }),
    [qk.dashboard(dashboard.id), qk.dashboards],
  );
  const remove = useApiMutation(() => api(`/dashboards/${dashboard.id}`, { method: "DELETE" }), [qk.dashboards]);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Dashboard settings"
      footer={
        <>
          <Button
            variant="danger"
            className="mr-auto"
            loading={remove.isPending}
            onClick={() => {
              if (confirm(`Delete "${dashboard.name}"? This can't be undone.`)) {
                remove.mutate(undefined, { onSuccess: () => router.push("/dashboards") });
              }
            }}
          >
            Delete
          </Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            disabled={!name.trim()}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" htmlFor="set-name">
          <Input id="set-name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description" htmlFor="set-desc">
          <Textarea id="set-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={shared}
            onChange={(e) => setShared(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          Shared with everyone
        </label>
      </div>
    </Dialog>
  );
}

export function DashboardPage() {
  const id = useRouteId();
  const { data, isLoading, error } = useDashboard(id);
  const qc = useQueryClient();
  const { width, containerRef, mounted } = useContainerWidth();
  const [layout, setLayout] = useState<LayoutItem[]>([]);
  const [editor, setEditor] = useState<{ tile: Tile | null } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Re-sync the local layout whenever the server copy changes (adjusting state during render).
  const [syncedFrom, setSyncedFrom] = useState<Dashboard | undefined>(undefined);
  if (data && data !== syncedFrom) {
    setSyncedFrom(data);
    setLayout(data.layout.lg);
  }

  const setDashboard = (d: Dashboard) => qc.setQueryData(qk.dashboard(id), d);

  const saveLayout = useApiMutation((lg: LayoutItem[]) =>
    api<Dashboard>(`/dashboards/${id}/layout`, { method: "PUT", body: { lg } }),
  );
  const resetLayout = useApiMutation(() => api<Dashboard>(`/dashboards/${id}/layout`, { method: "DELETE" }));
  const saveTile = useApiMutation(({ tileId, draft }: { tileId: string | null; draft: TileDraft }) =>
    tileId
      ? api<Dashboard>(`/dashboards/${id}/tiles/${tileId}`, {
          method: "PATCH",
          body: { title: draft.title, config: draft.config },
        })
      : api<Dashboard>(`/dashboards/${id}/tiles`, { method: "POST", body: draft }),
  );
  const deleteTile = useApiMutation((tileId: string) =>
    api<Dashboard>(`/dashboards/${id}/tiles/${tileId}`, { method: "DELETE" }),
  );

  const persist = (next: Layout) => {
    const lg = pick(next);
    setLayout(lg);
    saveLayout.mutate(lg, {
      onSuccess: (d) => {
        if (data && !data.is_owner && !data.has_personal_layout) toast.success("Saved as your personal layout");
        setDashboard(d);
      },
    });
  };

  const tilesById = useMemo(() => new Map((data?.tiles ?? []).map((t) => [t.id, t])), [data]);
  const isMobile = mounted && width < MOBILE_BREAKPOINT;

  if (error) {
    return (
      <Card>
        <EmptyState
          title="Dashboard not found"
          description="It may be private or deleted."
          action={
            <Link href="/dashboards">
              <Button>All dashboards</Button>
            </Link>
          }
        />
      </Card>
    );
  }

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 flex items-center gap-1 text-[13px] text-muted">
        <Link href="/dashboards" className="hover:text-fg">
          Dashboards
        </Link>
        <ChevronRight className="size-3.5" />
        <span className="truncate text-fg">{data?.name ?? "…"}</span>
      </nav>
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          {data ? (
            <>
              <div className="flex items-center gap-2">
                <h1 className="truncate text-xl font-semibold tracking-tight sm:text-2xl">{data.name}</h1>
                {data.is_shared && (
                  <Badge>
                    <Users className="size-3" /> Shared
                  </Badge>
                )}
              </div>
              <p className="mt-1 text-sm text-muted">
                {data.description || "No description"}
                {!data.is_owner && <> · by {data.owner.full_name}</>}
              </p>
            </>
          ) : (
            <Skeleton className="h-8 w-72" />
          )}
        </div>
        {data && (
          <div className="flex shrink-0 flex-wrap gap-2">
            {data.has_personal_layout && (
              <Button
                loading={resetLayout.isPending}
                onClick={() =>
                  resetLayout.mutate(undefined, {
                    onSuccess: (d) => {
                      setDashboard(d);
                      toast.success("Back to the owner's layout");
                    },
                  })
                }
              >
                <RotateCcw className="size-4" /> Reset my layout
              </Button>
            )}
            {data.can_edit && (
              <>
                <Button onClick={() => setSettingsOpen(true)} aria-label="Dashboard settings">
                  <Settings className="size-4" />
                </Button>
                <Button variant="primary" onClick={() => setEditor({ tile: null })}>
                  <Plus className="size-4" /> Add tile
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      <div ref={containerRef} data-testid="dashboard-grid">
        {isLoading || !data || !mounted ? (
          <div className="grid grid-cols-12 gap-4">
            <Skeleton className="col-span-6 h-72 rounded-xl" />
            <Skeleton className="col-span-6 h-72 rounded-xl" />
          </div>
        ) : data.tiles.length === 0 ? (
          <Card>
            <EmptyState
              title="This dashboard is empty"
              description={
                data.can_edit
                  ? "Add a chart, a headline number, a link or a note."
                  : "The owner hasn't added tiles yet."
              }
              action={data.can_edit && <Button onClick={() => setEditor({ tile: null })}>Add your first tile</Button>}
            />
          </Card>
        ) : isMobile ? (
          <div className="space-y-3">
            {[...layout]
              .sort((a, b) => a.y - b.y || a.x - b.x)
              .map((item) => {
                const tile = tilesById.get(item.i);
                if (!tile) return null;
                return (
                  <div key={item.i} style={{ height: Math.max(150, Math.min(item.h, 5) * ROW_HEIGHT) }}>
                    <TileFrame
                      tile={tile}
                      canEdit={data.can_edit}
                      draggable={false}
                      onEdit={() => setEditor({ tile })}
                      onDelete={() => deleteTile.mutate(tile.id, { onSuccess: setDashboard })}
                    />
                  </div>
                );
              })}
          </div>
        ) : (
          <GridLayout
            width={width}
            layout={layout}
            gridConfig={{ cols: COLS, rowHeight: ROW_HEIGHT, margin: [MARGIN, MARGIN], containerPadding: [0, 0] }}
            dragConfig={{ enabled: true, handle: ".tile-handle", cancel: ".tile-action" }}
            resizeConfig={{ enabled: true }}
            compactor={verticalCompactor}
            onLayoutChange={(l) => setLayout(pick(l))}
            onDragStop={(l) => persist(l)}
            onResizeStop={(l) => persist(l)}
          >
            {layout.map((item) => {
              const tile = tilesById.get(item.i);
              if (!tile) return <div key={item.i} />;
              return (
                <div key={item.i} data-testid="dashboard-tile">
                  <TileFrame
                    tile={tile}
                    canEdit={data.can_edit}
                    draggable
                    onEdit={() => setEditor({ tile })}
                    onDelete={() => {
                      if (confirm(`Remove "${tile.title}"?`)) deleteTile.mutate(tile.id, { onSuccess: setDashboard });
                    }}
                  />
                </div>
              );
            })}
          </GridLayout>
        )}
      </div>

      {editor && (
        <TileEditor
          key={editor.tile?.id ?? "new"}
          open
          tile={editor.tile}
          saving={saveTile.isPending}
          onClose={() => setEditor(null)}
          onSave={(draft) =>
            saveTile.mutate(
              { tileId: editor.tile?.id ?? null, draft },
              {
                onSuccess: (d) => {
                  setDashboard(d);
                  setEditor(null);
                  toast.success(editor.tile ? "Tile updated" : "Tile added");
                },
              },
            )
          }
        />
      )}
      {settingsOpen && data && <SettingsDialog dashboard={data} onClose={() => setSettingsOpen(false)} />}
    </>
  );
}
