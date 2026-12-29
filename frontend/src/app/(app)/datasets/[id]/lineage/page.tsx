"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";

import { LineageExplorer } from "@/components/lineage/lineage-explorer";
import { Skeleton } from "@/components/ui/primitives";
import { useDataset } from "@/lib/queries";

export default function LineageFullscreenPage() {
  const { id } = useParams<{ id: string }>();
  const { data } = useDataset(id);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <Link
          href={`/datasets/${id}?tab=lineage`}
          className="flex items-center gap-1 text-[13px] text-muted hover:text-fg"
        >
          <ArrowLeft className="size-4" /> Back
        </Link>
        <h1 className="truncate text-lg font-semibold">
          {data ? <>Lineage · {data.title}</> : <Skeleton className="h-6 w-64" />}
        </h1>
      </div>
      {data && (
        <LineageExplorer datasetId={id} columns={data.columns.map((c) => c.name)} height="calc(100vh - 150px)" />
      )}
    </div>
  );
}
