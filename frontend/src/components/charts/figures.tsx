import { AlertTriangle, CircleCheck, CircleDashed, CircleX } from "lucide-react";
import Link from "next/link";

import { CHECK_COLOR } from "@/components/ui/badges";
import { cn, formatCompact, formatDateTime } from "@/lib/format";
import type { QualityRun, QualityStatus } from "@/lib/types";

/** Stat tile: label · value (auto-compact, proportional figures) · optional context line. */
export function StatTile({
  label,
  value,
  context,
  href,
  tone,
}: {
  label: string;
  value: number | null | undefined;
  context?: React.ReactNode;
  href?: string;
  tone?: "warning" | "critical";
}) {
  const body = (
    <div
      className={cn(
        "h-full rounded-xl border border-border bg-surface px-4 py-3.5 transition-colors",
        href && "hover:border-border-strong hover:bg-surface-2/40",
      )}
    >
      <p className="text-[13px] text-muted">{label}</p>
      <p className="mt-1 text-[28px] font-semibold leading-tight tracking-tight text-fg">{formatCompact(value)}</p>
      {context && (
        <p
          className={cn(
            "mt-1 flex items-center gap-1 text-xs",
            tone === "critical" ? "text-critical-text" : tone === "warning" ? "text-warning-text" : "text-muted",
          )}
        >
          {context}
        </p>
      )}
    </div>
  );
  return href ? (
    <Link href={href} className="block h-full">
      {body}
    </Link>
  ) : (
    body
  );
}

/** Horizontal bar list for a single magnitude series: <=24px bars from one baseline,
 * 4px rounded data-end, value at the tip in text ink. */
export function BarList({
  rows,
  max,
  hrefFor,
  compact = false,
}: {
  rows: { key: string; label: string; value: number; detail?: string }[];
  max?: number;
  hrefFor?: (key: string) => string;
  /** Stacked label-over-bar layout for narrow containers. */
  compact?: boolean;
}) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  if (compact) {
    return (
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.key}>
            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className="truncate text-fg">{r.label}</span>
              <span className="shrink-0 text-xs font-semibold tabular-nums text-fg">{r.value}</span>
            </div>
            <div className="mt-1 h-1.5">
              <div
                className="h-full rounded-r-[4px] bg-[var(--series-1)]"
                style={{ width: `${Math.max(2, (r.value / top) * 100)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => {
        const pct = Math.max(2, (r.value / top) * 100);
        const inner = (
          <div className="grid grid-cols-[110px_1fr] items-center gap-3">
            <span className="truncate text-[13px] text-fg">{r.label}</span>
            <div className="flex items-center gap-2">
              <div className="h-5 min-w-0 flex-1">
                <div
                  className="h-full rounded-r-[4px] bg-[var(--series-1)] transition-[width]"
                  style={{ width: `${pct}%` }}
                  title={`${r.label}: ${r.value}${r.detail ? ` (${r.detail})` : ""}`}
                />
              </div>
              <span className="w-24 shrink-0 text-right text-xs tabular-nums text-muted">
                <span className="font-semibold text-fg">{r.value}</span>
                {r.detail && <span> · {r.detail}</span>}
              </span>
            </div>
          </div>
        );
        return (
          <li key={r.key}>
            {hrefFor ? (
              <Link href={hrefFor(r.key)} className="block rounded-md hover:bg-surface-2/60">
                {inner}
              </Link>
            ) : (
              inner
            )}
          </li>
        );
      })}
    </ul>
  );
}

const STATUS_META: Record<QualityStatus, { label: string; color: string; icon: typeof CircleCheck }> = {
  healthy: { label: "Healthy", color: "var(--good)", icon: CircleCheck },
  warning: { label: "Warning", color: "var(--warning)", icon: AlertTriangle },
  failing: { label: "Failing", color: "var(--critical)", icon: CircleX },
  unknown: { label: "No checks", color: "var(--border-strong)", icon: CircleDashed },
};

/** Thin segmented bar (one whole split into parts) + a legend that names every part. */
export function StatusBar({ counts }: { counts: Record<QualityStatus, number> }) {
  const order: QualityStatus[] = ["healthy", "warning", "failing", "unknown"];
  const total = order.reduce((s, k) => s + (counts[k] ?? 0), 0) || 1;
  return (
    <div>
      <div
        className="flex h-2 gap-[2px] overflow-hidden rounded-full"
        role="img"
        aria-label={order.map((k) => `${STATUS_META[k].label}: ${counts[k] ?? 0}`).join(", ")}
      >
        {order
          .filter((k) => (counts[k] ?? 0) > 0)
          .map((k) => (
            <div key={k} style={{ width: `${((counts[k] ?? 0) / total) * 100}%`, background: STATUS_META[k].color }} />
          ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
        {order.map((k) => {
          const Icon = STATUS_META[k].icon;
          return (
            <li key={k} className="flex items-center gap-1.5 text-muted">
              <Icon className="size-3.5" style={{ color: STATUS_META[k].color }} aria-hidden />
              <span className="font-semibold text-fg tabular-nums">{counts[k] ?? 0}</span> {STATUS_META[k].label}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Run history strip: one cell per run, oldest left. The cell is the hit target. */
export function RunStrip({ runs }: { runs: QualityRun[] }) {
  if (!runs.length) return <span className="text-xs text-subtle">No runs yet</span>;
  return (
    <div className="flex h-6 items-stretch gap-[2px]" role="list" aria-label="Recent run results, oldest first">
      {runs.map((r) => (
        <span
          key={r.id}
          role="listitem"
          title={`${formatDateTime(r.ran_at)} · ${r.status.toUpperCase()} · ${r.message}`}
          aria-label={`${formatDateTime(r.ran_at)}: ${r.status}`}
          className="w-1.5 rounded-[2px] transition-transform hover:scale-y-110"
          style={{ background: CHECK_COLOR[r.status] }}
        />
      ))}
    </div>
  );
}
