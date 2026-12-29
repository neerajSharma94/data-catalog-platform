"use client";

import { Play, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { RunStrip } from "@/components/charts/figures";
import { Badge, CheckBadge } from "@/components/ui/badges";
import { Dialog } from "@/components/ui/overlays";
import { Button, Card, EmptyState, Field, Input, Select, Skeleton } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { formatDateTime, humanize, timeAgo } from "@/lib/format";
import { qk, useApiMutation, useQualityChecks } from "@/lib/queries";
import type { CheckType, Dataset, QualityCheck } from "@/lib/types";

const CHECK_TYPES: { value: CheckType; label: string; threshold: string; hint: string }[] = [
  {
    value: "freshness",
    label: "Freshness",
    threshold: "Max hours since refresh",
    hint: "Fails when the dataset is older than this.",
  },
  {
    value: "row_count_min",
    label: "Minimum rows",
    threshold: "Minimum row count",
    hint: "Fails when the latest snapshot has fewer rows.",
  },
  {
    value: "row_count_change",
    label: "Volume change",
    threshold: "Max % change day over day",
    hint: "Catches sudden drops or spikes in volume.",
  },
  { value: "null_rate", label: "Null rate", threshold: "Max null % for the column", hint: "Requires a column." },
  {
    value: "schema_drift",
    label: "Schema drift",
    threshold: "",
    hint: "Fails when columns change versus the registered schema.",
  },
];

const DEFAULT_THRESHOLD: Record<CheckType, string> = {
  freshness: "36",
  row_count_min: "1000",
  row_count_change: "25",
  null_rate: "5",
  schema_drift: "",
};

function thresholdText(c: QualityCheck) {
  if (c.threshold === null) return "—";
  switch (c.check_type) {
    case "freshness":
      return `≤ ${c.threshold}h`;
    case "row_count_min":
      return `≥ ${c.threshold.toLocaleString()} rows`;
    case "row_count_change":
      return `≤ ${c.threshold}%`;
    case "null_rate":
      // Stored as a fraction (0.05 = 5%).
      return `≤ ${Math.round(c.threshold * 1000) / 10}%`;
    default:
      return String(c.threshold);
  }
}

export function QualityTab({ dataset }: { dataset: Dataset }) {
  const { data, isLoading } = useQualityChecks(dataset.id);
  const [adding, setAdding] = useState(false);
  const invalidate = [qk.quality(dataset.id), qk.dataset(dataset.id), qk.qualityOverview];
  const run = useApiMutation(() => api(`/datasets/${dataset.id}/quality-checks/run`, { method: "POST" }), invalidate);
  const toggle = useApiMutation(
    (c: QualityCheck) => api(`/quality-checks/${c.id}`, { method: "PATCH", body: { enabled: !c.enabled } }),
    invalidate,
  );
  const remove = useApiMutation((id: string) => api(`/quality-checks/${id}`, { method: "DELETE" }), invalidate);
  const canEdit = dataset.permissions.can_edit;

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <p className="text-[13px] text-muted">
          Checks run every 15 minutes. Each cell is one run, oldest on the left; critical failures mark the dataset as
          failing.
        </p>
        {canEdit && (
          <div className="flex gap-2">
            <Button
              size="sm"
              loading={run.isPending}
              onClick={() => run.mutate(undefined, { onSuccess: () => toast.success("Checks ran") })}
              disabled={!data?.length}
            >
              <Play className="size-3.5" /> Run now
            </Button>
            <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
              <Plus className="size-3.5" /> Add check
            </Button>
          </div>
        )}
      </div>
      {isLoading ? (
        <div className="space-y-2 p-5">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : !data?.length ? (
        <EmptyState
          title="No quality checks"
          description={
            canEdit
              ? "Add a freshness or volume check to start tracking this dataset."
              : "The owning team hasn't added checks yet."
          }
        />
      ) : (
        <ul className="divide-y divide-border">
          {data.map((c) => {
            const latest = c.history.at(-1);
            return (
              <li
                key={c.id}
                className="grid gap-3 px-5 py-3.5 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] md:items-center"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-fg">{c.name}</span>
                    <CheckBadge status={c.enabled ? c.last_status : null} />
                    {c.severity === "critical" && <Badge>Critical</Badge>}
                    {!c.enabled && <Badge>Disabled</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    {humanize(c.check_type)}
                    {c.column_name && (
                      <>
                        {" "}
                        on <code className="font-mono">{c.column_name}</code>
                      </>
                    )}{" "}
                    · {thresholdText(c)}
                    {latest && <> · {latest.message}</>}
                  </p>
                </div>
                <div className="min-w-0 overflow-hidden">
                  <RunStrip runs={c.history} />
                  <p className="mt-1 text-[11px] text-subtle" title={formatDateTime(c.last_run_at)}>
                    Last run {timeAgo(c.last_run_at)}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" onClick={() => toggle.mutate(c)}>
                      {c.enabled ? "Disable" : "Enable"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete ${c.name}`}
                      onClick={() => {
                        if (confirm(`Delete check "${c.name}"?`)) remove.mutate(c.id);
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <AddCheckDialog open={adding} onOpenChange={setAdding} dataset={dataset} />
    </Card>
  );
}

function AddCheckDialog({
  open,
  onOpenChange,
  dataset,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  dataset: Dataset;
}) {
  const [type, setTypeState] = useState<CheckType>("freshness");
  const [name, setName] = useState("");
  const [threshold, setThreshold] = useState("36");
  const [column, setColumn] = useState("");
  const [severity, setSeverity] = useState<"warning" | "critical">("warning");
  const meta = CHECK_TYPES.find((t) => t.value === type)!;
  const setType = (t: CheckType) => {
    setTypeState(t);
    setThreshold(DEFAULT_THRESHOLD[t]);
  };
  const create = useApiMutation(
    () =>
      api(`/datasets/${dataset.id}/quality-checks`, {
        method: "POST",
        body: {
          name: name || `${meta.label}${column ? ` (${column})` : ""}`,
          check_type: type,
          column_name: type === "null_rate" ? column : null,
          threshold:
            type === "schema_drift" ? null : type === "null_rate" ? Number(threshold) / 100 : Number(threshold),
          severity,
        },
      }),
    [qk.quality(dataset.id), qk.dataset(dataset.id)],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add quality check"
      description={meta.hint}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            loading={create.isPending}
            disabled={type === "null_rate" && !column}
            onClick={() =>
              create.mutate(undefined, {
                onSuccess: () => {
                  toast.success("Check added");
                  onOpenChange(false);
                  setName("");
                },
              })
            }
          >
            Add check
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Check type" htmlFor="check-type">
          <Select
            id="check-type"
            value={type}
            onChange={(e) => setType(e.target.value as CheckType)}
            className="w-full"
          >
            {CHECK_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        {type === "null_rate" && (
          <Field label="Column" htmlFor="check-column">
            <Select id="check-column" value={column} onChange={(e) => setColumn(e.target.value)} className="w-full">
              <option value="">Choose a column…</option>
              {dataset.columns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {meta.threshold && (
          <Field label={meta.threshold} htmlFor="check-threshold">
            <Input
              id="check-threshold"
              type="number"
              min={0}
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
            />
          </Field>
        )}
        <Field label="Name" htmlFor="check-name" hint="Optional; defaults to the check type.">
          <Input id="check-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={meta.label} />
        </Field>
        <Field label="Severity" htmlFor="check-severity" hint="Critical failures mark the dataset as failing.">
          <Select
            id="check-severity"
            value={severity}
            onChange={(e) => setSeverity(e.target.value as "warning" | "critical")}
            className="w-full"
          >
            <option value="warning">Warning</option>
            <option value="critical">Critical</option>
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}
