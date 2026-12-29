"use client";

import { BadgeCheck, FilePlus2, GitCommitHorizontal, ScanLine } from "lucide-react";

import { Avatar, Card, EmptyState, Skeleton } from "@/components/ui/primitives";
import { formatDateTime, humanize, timeAgo } from "@/lib/format";
import { useHistory } from "@/lib/queries";
import type { FieldChange } from "@/lib/types";

const ICONS: Record<string, typeof GitCommitHorizontal> = {
  create: FilePlus2,
  certify: BadgeCheck,
  decertify: BadgeCheck,
  ingestion: ScanLine,
};

function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "∅";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "∅";
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if ("data_type" in v) return `${String(v.name)} ${String(v.data_type)}${v.is_pii ? " · PII" : ""}`;
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? "yes" : "no";
  const s = String(value);
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

function fieldLabel(field: string) {
  if (field.startsWith("columns.")) {
    const [, col, attr] = field.split(".");
    return attr ? `${col}.${attr}` : `column ${col}`;
  }
  return humanize(field);
}

function ChangeRow({ change }: { change: FieldChange }) {
  const added = change.old === null;
  const removed = change.new === null;
  return (
    <tr className="border-b border-border/60 align-top last:border-0">
      <td className="whitespace-nowrap py-1.5 pr-4 font-mono text-[11.5px] text-muted">{fieldLabel(change.field)}</td>
      <td className="min-w-24 py-1.5 pr-4 text-[12.5px]">
        {added ? (
          <span className="text-subtle">added</span>
        ) : (
          <span className="rounded bg-critical-soft px-1 text-critical-text line-through decoration-1">
            {display(change.old)}
          </span>
        )}
      </td>
      <td className="py-1.5 text-[12.5px]">
        {removed ? (
          <span className="text-subtle">removed</span>
        ) : (
          <span className="rounded bg-good-soft px-1 text-good-text">{display(change.new)}</span>
        )}
      </td>
    </tr>
  );
}

export function HistoryTab({ datasetId }: { datasetId: string }) {
  const { data, isLoading } = useHistory(datasetId);
  if (isLoading) return <Skeleton className="h-64 rounded-xl" />;
  if (!data?.items.length)
    return (
      <Card>
        <EmptyState title="No history" />
      </Card>
    );
  return (
    <Card className="px-5 py-4">
      <ol className="relative space-y-6 border-l border-border pl-6">
        {data.items.map((v) => {
          const Icon = ICONS[v.change_type] ?? GitCommitHorizontal;
          const changes = v.changes.filter((c) => c.field !== "version");
          return (
            <li key={v.id} className="relative">
              <span className="absolute -left-[35px] top-0 flex size-5 items-center justify-center rounded-full border border-border bg-surface text-muted">
                <Icon className="size-3" aria-hidden />
              </span>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                <span className="rounded bg-surface-2 px-1.5 font-mono text-[11px] text-muted">v{v.version}</span>
                <span className="font-medium text-fg">{v.summary}</span>
                <span className="text-muted">·</span>
                {v.changed_by ? (
                  <span className="flex items-center gap-1.5 text-muted">
                    <Avatar name={v.changed_by.full_name} /> {v.changed_by.full_name}
                  </span>
                ) : (
                  <span className="text-muted">System</span>
                )}
                <span className="text-subtle" title={formatDateTime(v.changed_at)}>
                  {timeAgo(v.changed_at)}
                </span>
              </div>
              {changes.length > 0 && v.change_type !== "create" && (
                <div className="mt-2 w-fit max-w-full overflow-x-auto rounded-lg border border-border bg-surface-2/40 px-3 py-1.5">
                  <table className="w-auto">
                    <tbody>
                      {changes.slice(0, 12).map((c) => (
                        <ChangeRow key={c.field} change={c} />
                      ))}
                    </tbody>
                  </table>
                  {changes.length > 12 && (
                    <p className="py-1 text-xs text-muted">+{changes.length - 12} more changes</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
