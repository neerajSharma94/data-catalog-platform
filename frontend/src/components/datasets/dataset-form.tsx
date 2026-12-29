"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { Markdown } from "@/components/ui/markdown";
import { Button, Field, Input, Select, Textarea } from "@/components/ui/primitives";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { useDomains, useTeams } from "@/lib/queries";
import type { Column, DatasetType, UpdateFrequency } from "@/lib/types";

export const DATASET_TYPES: DatasetType[] = ["table", "view", "stream", "file", "api", "model"];
export const FREQUENCIES: UpdateFrequency[] = ["realtime", "hourly", "daily", "weekly", "monthly", "ad_hoc"];

export interface DatasetFormValues {
  name: string;
  source_system: string;
  title: string;
  description: string;
  domain: string;
  tags: string;
  dataset_type: DatasetType;
  update_frequency: UpdateFrequency;
  owner_team_id: string;
  columns: Column[];
}

export function emptyColumn(): Column {
  return {
    name: "",
    data_type: "text",
    description: "",
    is_pii: false,
    pii_category: null,
    nullable: true,
    is_primary_key: false,
  };
}

export function parseTags(raw: string): string[] {
  return raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Shared fields for registering and editing a dataset. */
export function DatasetFields({
  values,
  onChange,
  mode,
}: {
  values: DatasetFormValues;
  onChange: (patch: Partial<DatasetFormValues>) => void;
  mode: "create" | "edit";
}) {
  const { hasRole } = useAuth();
  const teams = useTeams();
  const domains = useDomains();
  const [preview, setPreview] = useState(false);
  // Stewards register datasets for their own team; admins can pick any team / transfer ownership.
  const teamLocked = !hasRole("admin");

  return (
    <div className="space-y-4">
      {mode === "create" && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Source system" htmlFor="ds-source" hint="e.g. warehouse, postgres, kafka">
            <Input
              id="ds-source"
              value={values.source_system}
              onChange={(e) => onChange({ source_system: e.target.value })}
              required
            />
          </Field>
          <Field label="Physical name" htmlFor="ds-name" hint="schema.table or topic name; forms the URN">
            <Input
              id="ds-name"
              value={values.name}
              onChange={(e) => onChange({ name: e.target.value })}
              placeholder="fct_orders"
              className="font-mono"
              required
            />
          </Field>
        </div>
      )}
      <Field label="Title" htmlFor="ds-title">
        <Input id="ds-title" value={values.title} onChange={(e) => onChange({ title: e.target.value })} required />
      </Field>
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <label htmlFor="ds-desc" className="text-[13px] font-medium text-fg">
            Description <span className="font-normal text-muted">(Markdown)</span>
          </label>
          <div className="flex rounded-md border border-border p-0.5 text-xs">
            {["Write", "Preview"].map((label) => (
              <button
                key={label}
                type="button"
                onClick={() => setPreview(label === "Preview")}
                className={cn(
                  "rounded px-2 py-0.5",
                  preview === (label === "Preview") ? "bg-surface-2 font-medium text-fg" : "text-muted",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {preview ? (
          <div className="min-h-40 rounded-lg border border-border px-4 py-3">
            <Markdown>{values.description || "_Nothing to preview_"}</Markdown>
          </div>
        ) : (
          <Textarea
            id="ds-desc"
            rows={8}
            value={values.description}
            onChange={(e) => onChange({ description: e.target.value })}
            className="font-mono text-[13px]"
          />
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Domain" htmlFor="ds-domain">
          <Input
            id="ds-domain"
            list="ds-domain-list"
            value={values.domain}
            onChange={(e) => onChange({ domain: e.target.value })}
            required
          />
          <datalist id="ds-domain-list">
            {domains.data?.map((d) => (
              <option key={d.domain} value={d.domain} />
            ))}
          </datalist>
        </Field>
        <Field
          label="Owner team"
          htmlFor="ds-team"
          hint={teamLocked ? "Only admins can transfer ownership." : undefined}
        >
          <Select
            id="ds-team"
            value={values.owner_team_id}
            onChange={(e) => onChange({ owner_team_id: e.target.value })}
            disabled={teamLocked}
            className="w-full"
          >
            {teams.data?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Type" htmlFor="ds-type">
          <Select
            id="ds-type"
            value={values.dataset_type}
            onChange={(e) => onChange({ dataset_type: e.target.value as DatasetType })}
            className="w-full"
          >
            {DATASET_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Update frequency" htmlFor="ds-freq">
          <Select
            id="ds-freq"
            value={values.update_frequency}
            onChange={(e) => onChange({ update_frequency: e.target.value as UpdateFrequency })}
            className="w-full"
          >
            {FREQUENCIES.map((f) => (
              <option key={f} value={f}>
                {f.replace("_", " ")}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Tags" htmlFor="ds-tags" hint="Comma separated, lowercase with dashes">
        <Input
          id="ds-tags"
          value={values.tags}
          onChange={(e) => onChange({ tags: e.target.value })}
          placeholder="finance, revenue, tier-1"
        />
      </Field>
    </div>
  );
}

/** Editable column list used when registering a dataset by hand. */
export function ColumnsEditor({ columns, onChange }: { columns: Column[]; onChange: (cols: Column[]) => void }) {
  const update = (i: number, patch: Partial<Column>) =>
    onChange(columns.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div className="space-y-2">
      {columns.map((c, i) => (
        <div key={i} className="grid grid-cols-[1fr_120px_1.4fr_auto_auto] items-center gap-2">
          <Input
            value={c.name}
            onChange={(e) => update(i, { name: e.target.value })}
            placeholder="column_name"
            className="font-mono text-[13px]"
            aria-label={`Column ${i + 1} name`}
          />
          <Input
            value={c.data_type}
            onChange={(e) => update(i, { data_type: e.target.value })}
            className="font-mono text-[13px]"
            aria-label={`Column ${i + 1} type`}
          />
          <Input
            value={c.description}
            onChange={(e) => update(i, { description: e.target.value })}
            placeholder="Description"
            aria-label={`Column ${i + 1} description`}
          />
          <label className="flex items-center gap-1 text-xs text-muted">
            <input
              type="checkbox"
              checked={c.is_pii}
              onChange={(e) => update(i, { is_pii: e.target.checked, pii_category: e.target.checked ? "other" : null })}
              className="accent-[var(--critical)]"
            />
            PII
          </label>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => onChange(columns.filter((_, j) => j !== i))}
            aria-label={`Remove column ${i + 1}`}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      ))}
      <Button type="button" size="sm" onClick={() => onChange([...columns, emptyColumn()])}>
        <Plus className="size-3.5" /> Add column
      </Button>
    </div>
  );
}
