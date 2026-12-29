import Link from "next/link";

import { CertifiedBadge, DatasetTypeIcon, FreshnessBadge, PiiBadge, QualityBadge } from "@/components/ui/badges";
import { timeAgo } from "@/lib/format";
import type { DatasetSummary } from "@/lib/types";

export function DatasetRow({ dataset }: { dataset: DatasetSummary }) {
  return (
    <Link
      href={`/datasets/${dataset.id}`}
      className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface-2/60"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted">
        <DatasetTypeIcon type={dataset.dataset_type} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-fg">{dataset.title}</span>
          {dataset.certified && <CertifiedBadge compact />}
        </div>
        <p className="truncate font-mono text-[11px] text-muted">{dataset.urn}</p>
      </div>
      <div className="hidden shrink-0 items-center gap-1.5 md:flex">
        {dataset.has_pii && <PiiBadge />}
        <FreshnessBadge status={dataset.freshness_status} />
        <QualityBadge status={dataset.quality_status} />
      </div>
      <span className="hidden w-24 shrink-0 text-right text-xs text-subtle sm:block">
        {timeAgo(dataset.updated_at)}
      </span>
    </Link>
  );
}
