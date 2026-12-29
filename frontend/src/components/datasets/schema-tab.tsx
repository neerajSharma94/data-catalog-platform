"use client";

import { KeyRound, Pencil, Search, ShieldAlert, Zap } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badges";
import { Dialog } from "@/components/ui/overlays";
import { Button, Card, EmptyState, Input, Select, Skeleton } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { qk, useApiMutation, useImpact } from "@/lib/queries";
import type { Column, Dataset } from "@/lib/types";

const PII_CATEGORIES = [
  "contact",
  "identity",
  "location",
  "government_id",
  "financial",
  "online_identifier",
  "health",
  "other",
];

export function SchemaTab({ dataset }: { dataset: Dataset }) {
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Column[]>(dataset.columns);
  const [impactColumn, setImpactColumn] = useState<string | null>(null);

  const save = useApiMutation(
    (columns: Column[]) =>
      api<Dataset>(`/datasets/${dataset.id}`, {
        method: "PATCH",
        body: {
          expected_version: dataset.version,
          columns: columns.map((c) => ({
            name: c.name,
            data_type: c.data_type,
            description: c.description,
            is_pii: c.is_pii,
            pii_category: c.pii_category,
            nullable: c.nullable,
            is_primary_key: c.is_primary_key,
          })),
        },
      }),
    [qk.dataset(dataset.id), qk.history(dataset.id)],
  );

  const rows = editing ? draft : dataset.columns;
  const visible = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? rows.filter((c) => c.name.toLowerCase().includes(f) || c.description.toLowerCase().includes(f)) : rows;
  }, [rows, filter]);
  const piiCount = dataset.columns.filter((c) => c.is_pii).length;

  const patch = (name: string, change: Partial<Column>) =>
    setDraft((cols) => cols.map((c) => (c.name === name ? { ...c, ...change } : c)));

  if (!dataset.columns.length) {
    return (
      <Card>
        <EmptyState
          title="No schema recorded"
          description="Run an ingestion scan or edit the dataset to add columns."
        />
      </Card>
    );
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex items-center gap-3 text-[13px] text-muted">
          <span>
            <span className="font-semibold text-fg">{dataset.columns.length}</span> columns
          </span>
          {piiCount > 0 && (
            <span className="flex items-center gap-1 text-critical-text">
              <ShieldAlert className="size-3.5" /> {piiCount} flagged as PII
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter columns"
              className="h-8 w-48 pl-8 text-[13px]"
              aria-label="Filter columns"
            />
          </div>
          {dataset.permissions.can_edit &&
            (editing ? (
              <>
                <Button size="sm" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={save.isPending}
                  onClick={() =>
                    save.mutate(draft, {
                      onSuccess: () => {
                        toast.success("Schema updated");
                        setEditing(false);
                      },
                    })
                  }
                >
                  Save schema
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                onClick={() => {
                  setDraft(dataset.columns);
                  setEditing(true);
                }}
              >
                <Pencil className="size-3.5" /> Edit
              </Button>
            ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted">
              <th className="px-5 py-2 font-medium">Column</th>
              <th className="px-3 py-2 font-medium">Type</th>
              <th className="px-3 py-2 font-medium">Description</th>
              <th className="px-3 py-2 font-medium">Personal data</th>
              <th className="px-5 py-2 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((c) => (
              <tr key={c.name} className="border-b border-border/60 align-top last:border-0 hover:bg-surface-2/40">
                <td className="px-5 py-2.5">
                  <div className="flex items-center gap-1.5">
                    <code className="font-mono text-[12.5px] font-medium text-fg">{c.name}</code>
                    {c.is_primary_key && <KeyRound className="size-3 text-warning-text" aria-label="Primary key" />}
                  </div>
                  {!c.nullable && <span className="text-[11px] text-subtle">not null</span>}
                </td>
                <td className="px-3 py-2.5">
                  <code className="font-mono text-xs text-muted">{c.data_type}</code>
                </td>
                <td className="min-w-64 px-3 py-2.5 text-muted">
                  {editing ? (
                    <Input
                      value={c.description}
                      onChange={(e) => patch(c.name, { description: e.target.value })}
                      className="h-8 text-[13px]"
                      aria-label={`Description for ${c.name}`}
                    />
                  ) : (
                    c.description || <span className="text-subtle">—</span>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  {editing ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={c.is_pii}
                        onChange={(e) =>
                          patch(c.name, {
                            is_pii: e.target.checked,
                            pii_category: e.target.checked ? (c.pii_category ?? "other") : null,
                          })
                        }
                        aria-label={`${c.name} contains PII`}
                        className="accent-[var(--critical)]"
                      />
                      {c.is_pii && (
                        <Select
                          value={c.pii_category ?? "other"}
                          onChange={(e) => patch(c.name, { pii_category: e.target.value })}
                          className="h-7 py-0 text-xs"
                          aria-label={`PII category for ${c.name}`}
                        >
                          {PII_CATEGORIES.map((p) => (
                            <option key={p} value={p}>
                              {p.replace(/_/g, " ")}
                            </option>
                          ))}
                        </Select>
                      )}
                    </div>
                  ) : c.is_pii ? (
                    <Badge tone="critical">
                      <ShieldAlert className="size-3" aria-hidden />
                      {(c.pii_category ?? "PII").replace(/_/g, " ")}
                    </Badge>
                  ) : null}
                </td>
                <td className="px-5 py-2.5 text-right">
                  {!editing && dataset.downstream_count > 0 && (
                    <button
                      onClick={() => setImpactColumn(c.name)}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-surface-2 hover:text-fg"
                      title="Which downstream columns depend on this one?"
                    >
                      <Zap className="size-3" /> Impact
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ColumnImpactDialog datasetId={dataset.id} column={impactColumn} onClose={() => setImpactColumn(null)} />
    </Card>
  );
}

function ColumnImpactDialog({
  datasetId,
  column,
  onClose,
}: {
  datasetId: string;
  column: string | null;
  onClose: () => void;
}) {
  const { data, isLoading } = useImpact(datasetId, column, !!column);
  return (
    <Dialog
      open={!!column}
      onOpenChange={(o) => !o && onClose()}
      title={`Column impact: ${column ?? ""}`}
      description="Downstream columns derived from this one, following column-level lineage."
    >
      {isLoading || !data ? (
        <Skeleton className="h-32" />
      ) : data.total === 0 ? (
        <p className="text-sm text-muted">No downstream columns are derived from this column.</p>
      ) : (
        <div className="space-y-3">
          <p className="text-[13px] text-muted">
            <span className="font-semibold text-fg">{data.total}</span> dataset{data.total === 1 ? "" : "s"} across{" "}
            {data.teams.length} team{data.teams.length === 1 ? "" : "s"}, up to {data.max_depth} hop
            {data.max_depth === 1 ? "" : "s"} away.
          </p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.datasets.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                <div className="min-w-0">
                  <Link href={`/datasets/${d.id}`} className="font-medium hover:text-accent-text" onClick={onClose}>
                    {d.title}
                  </Link>
                  <p className="truncate font-mono text-[11px] text-muted">{d.columns.join(", ")}</p>
                </div>
                <span className="shrink-0 text-xs text-muted">hop {d.depth}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
