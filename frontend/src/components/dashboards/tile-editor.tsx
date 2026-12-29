"use client";

import { AreaChart, BarChart3, FileText, Hash, LineChart, Link2 } from "lucide-react";
import { useState } from "react";

import { Dialog } from "@/components/ui/overlays";
import { Button, Field, Input, Select, Textarea } from "@/components/ui/primitives";
import { cn } from "@/lib/format";
import type { Tile, TileConfig } from "@/lib/types";

import { DatasetPicker } from "./dataset-picker";
import { STAT_OPTIONS } from "./tiles";

type Kind = TileConfig["kind"];

const KINDS: { value: Kind; label: string; icon: typeof LineChart; description: string }[] = [
  { value: "chart", label: "Chart", icon: LineChart, description: "Row count or freshness over time" },
  { value: "stat", label: "Number", icon: Hash, description: "A single headline figure" },
  { value: "link", label: "Link", icon: Link2, description: "Runbook, report or doc" },
  { value: "markdown", label: "Note", icon: FileText, description: "Markdown text" },
];

const DEFAULT_SIZE: Record<Kind, { w: number; h: number }> = {
  chart: { w: 6, h: 4 },
  stat: { w: 3, h: 2 },
  link: { w: 3, h: 2 },
  markdown: { w: 4, h: 3 },
};

export interface TileDraft {
  title: string;
  config: TileConfig;
  w: number;
  h: number;
}

function defaults(kind: Kind): TileConfig {
  switch (kind) {
    case "chart":
      return { kind, dataset_ids: [], metric: "row_count", days: 30, chart: "line" };
    case "stat":
      return { kind, stat: "datasets", dataset_id: null };
    case "link":
      return { kind, url: "https://", description: "" };
    case "markdown":
      return { kind, body: "" };
  }
}

function valid(config: TileConfig): boolean {
  switch (config.kind) {
    case "chart":
      return config.dataset_ids.length > 0;
    case "stat":
      return config.stat !== "row_count" || !!config.dataset_id;
    case "link":
      return /^https?:\/\/.+\..+/.test(config.url);
    case "markdown":
      return config.body.trim().length > 0;
  }
}

export function TileEditor({
  open,
  tile,
  onClose,
  onSave,
  saving,
}: {
  open: boolean;
  tile: Tile | null;
  onClose: () => void;
  onSave: (draft: TileDraft) => void;
  saving: boolean;
}) {
  const [title, setTitle] = useState(tile?.title ?? "");
  const [config, setConfig] = useState<TileConfig>(tile?.config ?? defaults("chart"));
  const patch = (p: Partial<TileConfig>) => setConfig((c) => ({ ...c, ...p }) as TileConfig);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={tile ? "Edit tile" : "Add tile"}
      wide
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!title.trim() || !valid(config)}
            onClick={() => onSave({ title: title.trim(), config, ...DEFAULT_SIZE[config.kind] })}
          >
            {tile ? "Save tile" : "Add tile"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {!tile && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Tile type">
            {KINDS.map((k) => {
              const Icon = k.icon;
              const active = config.kind === k.value;
              return (
                <button
                  key={k.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setConfig(defaults(k.value))}
                  className={cn(
                    "rounded-lg border px-3 py-2.5 text-left transition-colors",
                    active ? "border-accent bg-accent-soft" : "border-border hover:border-border-strong",
                  )}
                >
                  <Icon className={cn("mb-1.5 size-4", active ? "text-accent-text" : "text-muted")} />
                  <p className="text-[13px] font-medium">{k.label}</p>
                  <p className="text-[11px] leading-snug text-muted">{k.description}</p>
                </button>
              );
            })}
          </div>
        )}

        <Field label="Title" htmlFor="tile-title">
          <Input
            id="tile-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Orders volume"
          />
        </Field>

        {config.kind === "chart" && (
          <>
            <Field label="Datasets" htmlFor="tile-datasets" hint="Up to 5; each keeps its colour in the order added.">
              <DatasetPicker
                id="tile-datasets"
                value={config.dataset_ids}
                onChange={(ids) => patch({ dataset_ids: ids })}
                max={5}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Metric" htmlFor="tile-metric">
                <Select
                  id="tile-metric"
                  value={config.metric}
                  onChange={(e) => patch({ metric: e.target.value as "row_count" })}
                  className="w-full"
                >
                  <option value="row_count">Row count</option>
                  <option value="freshness_lag_hours">Freshness lag (hours)</option>
                </Select>
              </Field>
              <Field label="Range" htmlFor="tile-days">
                <Select
                  id="tile-days"
                  value={config.days}
                  onChange={(e) => patch({ days: Number(e.target.value) })}
                  className="w-full"
                >
                  {[7, 30, 90, 180].map((d) => (
                    <option key={d} value={d}>
                      Last {d} days
                    </option>
                  ))}
                </Select>
              </Field>
              <div>
                <p className="mb-1.5 text-[13px] font-medium">Style</p>
                <div className="flex gap-1" role="radiogroup" aria-label="Chart style">
                  {(
                    [
                      ["line", LineChart],
                      ["area", AreaChart],
                      ["bar", BarChart3],
                    ] as const
                  ).map(([kind, Icon]) => (
                    <button
                      key={kind}
                      type="button"
                      role="radio"
                      aria-checked={config.chart === kind}
                      aria-label={kind}
                      onClick={() => patch({ chart: kind })}
                      className={cn(
                        "flex h-9 flex-1 items-center justify-center rounded-lg border",
                        config.chart === kind
                          ? "border-accent bg-accent-soft text-accent-text"
                          : "border-border text-muted",
                      )}
                    >
                      <Icon className="size-4" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}

        {config.kind === "stat" && (
          <>
            <Field label="Figure" htmlFor="tile-stat">
              <Select
                id="tile-stat"
                value={config.stat}
                onChange={(e) => patch({ stat: e.target.value as "datasets" })}
                className="w-full"
              >
                {STAT_OPTIONS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.value === "row_count" ? "Rows in a dataset" : s.label}
                  </option>
                ))}
              </Select>
            </Field>
            {config.stat === "row_count" && (
              <Field label="Dataset" htmlFor="tile-stat-dataset">
                <DatasetPicker
                  id="tile-stat-dataset"
                  value={config.dataset_id ? [config.dataset_id] : []}
                  onChange={(ids) => patch({ dataset_id: ids[0] ?? null })}
                  max={1}
                />
              </Field>
            )}
          </>
        )}

        {config.kind === "link" && (
          <>
            <Field label="URL" htmlFor="tile-url">
              <Input id="tile-url" type="url" value={config.url} onChange={(e) => patch({ url: e.target.value })} />
            </Field>
            <Field label="Description" htmlFor="tile-link-desc">
              <Input
                id="tile-link-desc"
                value={config.description}
                onChange={(e) => patch({ description: e.target.value })}
              />
            </Field>
          </>
        )}

        {config.kind === "markdown" && (
          <Field label="Note (Markdown)" htmlFor="tile-md">
            <Textarea
              id="tile-md"
              rows={8}
              value={config.body}
              onChange={(e) => patch({ body: e.target.value })}
              className="font-mono text-[13px]"
            />
          </Field>
        )}
      </div>
    </Dialog>
  );
}
