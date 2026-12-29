import {
  AlertTriangle,
  BadgeCheck,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  Database,
  FileText,
  Radio,
  ShieldAlert,
  Sparkles,
  Table2,
  Webhook,
  Eye,
} from "lucide-react";

import { cn } from "@/lib/format";
import type { CheckStatus, DatasetType, FreshnessStatus, QualityStatus } from "@/lib/types";

export function Badge({
  children,
  tone = "neutral",
  className,
  title,
}: {
  children: React.ReactNode;
  tone?: "neutral" | "accent" | "good" | "warning" | "critical";
  className?: string;
  title?: string;
}) {
  const tones = {
    neutral: "bg-surface-2 text-muted border-border",
    accent: "bg-accent-soft text-accent-text border-transparent",
    good: "bg-good-soft text-good-text border-transparent",
    warning: "bg-warning-soft text-warning-text border-transparent",
    critical: "bg-critical-soft text-critical-text border-transparent",
  };
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-4",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

// Status colours always ship with an icon and a label, never colour alone.
const QUALITY: Record<
  QualityStatus,
  { tone: "good" | "warning" | "critical" | "neutral"; icon: typeof CircleCheck; label: string }
> = {
  healthy: { tone: "good", icon: CircleCheck, label: "Healthy" },
  warning: { tone: "warning", icon: AlertTriangle, label: "Warning" },
  failing: { tone: "critical", icon: CircleX, label: "Failing" },
  unknown: { tone: "neutral", icon: CircleDashed, label: "No checks" },
};

export function QualityBadge({ status }: { status: QualityStatus }) {
  const q = QUALITY[status];
  const Icon = q.icon;
  return (
    <Badge tone={q.tone} title={`Data quality: ${q.label}`}>
      <Icon className="size-3" aria-hidden />
      {q.label}
    </Badge>
  );
}

export function FreshnessBadge({ status }: { status: FreshnessStatus }) {
  if (status === "unknown") return null;
  return status === "fresh" ? (
    <Badge tone="neutral" title="Refreshed within its SLA">
      <Clock className="size-3" aria-hidden />
      Fresh
    </Badge>
  ) : (
    <Badge tone="warning" title="Not refreshed within its SLA">
      <Clock className="size-3" aria-hidden />
      Stale
    </Badge>
  );
}

export function CertifiedBadge({ compact = false }: { compact?: boolean }) {
  return (
    <Badge tone="accent" title="Certified: owned, documented, tested and on an SLA">
      <BadgeCheck className="size-3" aria-hidden />
      {!compact && "Certified"}
    </Badge>
  );
}

export function PiiBadge() {
  return (
    <Badge tone="critical" title="Contains personally identifiable information">
      <ShieldAlert className="size-3" aria-hidden />
      PII
    </Badge>
  );
}

const CHECK: Record<
  CheckStatus,
  { tone: "good" | "warning" | "critical" | "neutral"; icon: typeof CircleCheck; label: string }
> = {
  pass: { tone: "good", icon: CircleCheck, label: "Pass" },
  warn: { tone: "warning", icon: AlertTriangle, label: "Warn" },
  fail: { tone: "critical", icon: CircleX, label: "Fail" },
  error: { tone: "neutral", icon: CircleDashed, label: "Error" },
};

export function CheckBadge({ status }: { status: CheckStatus | null }) {
  if (!status) return <Badge>Not run</Badge>;
  const c = CHECK[status];
  const Icon = c.icon;
  return (
    <Badge tone={c.tone}>
      <Icon className="size-3" aria-hidden />
      {c.label}
    </Badge>
  );
}

export const CHECK_COLOR: Record<CheckStatus, string> = {
  pass: "var(--good)",
  warn: "var(--warning)",
  fail: "var(--critical)",
  error: "var(--border-strong)",
};

const TYPE_ICON: Record<DatasetType, typeof Table2> = {
  table: Table2,
  view: Eye,
  stream: Radio,
  file: FileText,
  api: Webhook,
  model: Sparkles,
};

export function DatasetTypeIcon({ type, className }: { type: DatasetType; className?: string }) {
  const Icon = TYPE_ICON[type] ?? Database;
  return <Icon className={cn("size-4", className)} aria-label={type} />;
}
