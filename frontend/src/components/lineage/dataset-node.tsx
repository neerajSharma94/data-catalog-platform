"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { BadgeCheck, Minus, Plus, ShieldAlert } from "lucide-react";
import { memo } from "react";

import { DatasetTypeIcon } from "@/components/ui/badges";
import { cn } from "@/lib/format";
import type { LineageNode, QualityStatus } from "@/lib/types";

import { NODE_HEIGHT, NODE_WIDTH, type Direction } from "./layout";

export type DatasetNodeData = {
  dataset: LineageNode;
  isRoot: boolean;
  hiddenUp: number;
  hiddenDown: number;
  canCollapseUp: boolean;
  canCollapseDown: boolean;
  /** "impacted" = downstream of the change; "dimmed" = outside the impact set. */
  emphasis: "none" | "impacted" | "dimmed";
  impactDepth?: number;
  impactColumns?: string[];
  onToggle: (id: string, dir: Direction, expand: boolean) => void;
};

export type DatasetFlowNode = Node<DatasetNodeData, "dataset">;

const QUALITY_DOT: Record<QualityStatus, string> = {
  healthy: "bg-good",
  warning: "bg-warning",
  failing: "bg-critical",
  unknown: "bg-border-strong",
};

const QUALITY_LABEL: Record<QualityStatus, string> = {
  healthy: "Quality: healthy",
  warning: "Quality: warning",
  failing: "Quality: failing",
  unknown: "Quality: no checks",
};

function ToggleButton({
  side,
  hidden,
  canCollapse,
  onExpand,
  onCollapse,
}: {
  side: "left" | "right";
  hidden: number;
  canCollapse: boolean;
  onExpand: () => void;
  onCollapse: () => void;
}) {
  if (!hidden && !canCollapse) return null;
  const label = side === "left" ? "upstream" : "downstream";
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        if (hidden) onExpand();
        else onCollapse();
      }}
      title={hidden ? `Show ${hidden} more ${label}` : `Collapse ${label}`}
      aria-label={hidden ? `Show ${hidden} more ${label}` : `Collapse ${label}`}
      className={cn(
        "nodrag nopan absolute top-1/2 z-10 flex h-5 min-w-5 -translate-y-1/2 items-center justify-center gap-0.5 rounded-full",
        "border border-border-strong bg-surface px-1 text-[10px] font-semibold text-muted shadow-sm hover:border-accent hover:text-accent-text",
        side === "left" ? "-left-2.5 -translate-x-1/2" : "-right-2.5 translate-x-1/2",
      )}
    >
      {hidden ? (
        <>
          <Plus className="size-2.5" />
          {hidden}
        </>
      ) : (
        <Minus className="size-2.5" />
      )}
    </button>
  );
}

/** "warehouse.sales.fct_orders" -> ["warehouse", "sales.fct_orders"]. */
export function splitUrn(urn: string): [string, string] {
  const i = urn.indexOf(".");
  return i > 0 ? [urn.slice(0, i), urn.slice(i + 1)] : ["", urn];
}

function DatasetNodeImpl({ data, selected }: NodeProps<DatasetFlowNode>) {
  const d = data.dataset;
  // The source system prefix ("warehouse.") is in the tooltip and the side panel; dropping it
  // here lets "schema.table" fit without truncating mid-word.
  const [, name] = splitUrn(d.urn);
  return (
    <div
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
      className={cn(
        "relative flex flex-col justify-center rounded-xl border bg-surface px-3 py-2 shadow-sm transition-opacity",
        data.isRoot ? "border-accent ring-2 ring-accent/25" : "border-border",
        selected && !data.isRoot && "border-fg/40 ring-2 ring-fg/10",
        data.emphasis === "impacted" && "border-critical ring-2 ring-critical/20",
        data.emphasis === "dimmed" && "opacity-40",
      )}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-border-strong" />
      <div className="flex items-center gap-1.5">
        <DatasetTypeIcon type={d.dataset_type} className="size-3.5 shrink-0 text-muted" />
        <span className="truncate text-[13px] font-semibold text-fg" title={d.title}>
          {d.title}
        </span>
        {d.certified && <BadgeCheck className="size-3.5 shrink-0 text-accent-text" aria-label="Certified" />}
        {d.has_pii && <ShieldAlert className="size-3.5 shrink-0 text-critical-text" aria-label="Contains PII" />}
      </div>
      <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted" title={d.urn}>
        {name}
      </p>
      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
        <span className={cn("size-1.5 rounded-full", QUALITY_DOT[d.quality_status])} aria-hidden />
        <span className="sr-only">{QUALITY_LABEL[d.quality_status]}</span>
        <span className="min-w-0 truncate">{d.owner_team}</span>
        {data.emphasis === "impacted" && data.impactDepth !== undefined && (
          <span className="ml-auto shrink-0 rounded bg-critical-soft px-1 text-[10px] font-medium text-critical-text">
            {data.impactColumns?.length ? data.impactColumns.slice(0, 2).join(", ") : `hop ${data.impactDepth}`}
          </span>
        )}
      </div>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-border-strong" />
      <ToggleButton
        side="left"
        hidden={data.hiddenUp}
        canCollapse={data.canCollapseUp}
        onExpand={() => data.onToggle(d.id, "up", true)}
        onCollapse={() => data.onToggle(d.id, "up", false)}
      />
      <ToggleButton
        side="right"
        hidden={data.hiddenDown}
        canCollapse={data.canCollapseDown}
        onExpand={() => data.onToggle(d.id, "down", true)}
        onCollapse={() => data.onToggle(d.id, "down", false)}
      />
    </div>
  );
}

export const DatasetNode = memo(DatasetNodeImpl);
