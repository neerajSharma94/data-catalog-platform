"use client";

import { useState } from "react";

import { cn, humanize } from "@/lib/format";
import type { FacetValue } from "@/lib/types";

export const FACET_LABELS: Record<string, string> = {
  domain: "Domain",
  owner: "Owner team",
  tags: "Tags",
  type: "Type",
  quality: "Quality",
  certified: "Certification",
  pii: "Personal data",
};

export const FACET_ORDER = ["certified", "pii", "domain", "owner", "quality", "type", "tags"];

export function facetValueLabel(facet: string, value: string, teamNames: Record<string, string>): string {
  if (facet === "certified") return value === "true" ? "Certified" : "Not certified";
  if (facet === "pii") return value === "true" ? "Contains PII" : "No PII";
  if (facet === "owner") return teamNames[value] ?? value;
  if (facet === "quality" && value === "unknown") return "No checks";
  return facet === "tags" ? value : humanize(value);
}

export function FacetGroup({
  facet,
  values,
  selected,
  onToggle,
  teamNames,
}: {
  facet: string;
  values: FacetValue[];
  selected: string[];
  onToggle: (value: string) => void;
  teamNames: Record<string, string>;
}) {
  const [expanded, setExpanded] = useState(false);
  // Keep selected values visible even if they have no hits under the other filters.
  const merged = [...values];
  selected.forEach((v) => {
    if (!merged.some((m) => m.value === v)) merged.push({ value: v, count: 0 });
  });
  if (!merged.length) return null;
  const visible = expanded ? merged : merged.slice(0, 6);
  return (
    <fieldset className="border-b border-border pb-4 last:border-0">
      <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">{FACET_LABELS[facet]}</legend>
      <ul className="space-y-0.5">
        {visible.map((v) => {
          const checked = selected.includes(v.value);
          const id = `facet-${facet}-${v.value}`;
          return (
            <li key={v.value}>
              <label
                htmlFor={id}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[13px] hover:bg-surface-2",
                  checked ? "text-fg" : "text-muted",
                )}
              >
                <input
                  id={id}
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(v.value)}
                  className="size-3.5 rounded border-border accent-[var(--accent)]"
                />
                <span className="flex-1 truncate">{facetValueLabel(facet, v.value, teamNames)}</span>
                <span className="text-xs tabular-nums text-subtle">{v.count}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {merged.length > 6 && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="mt-1 px-1.5 text-xs text-accent-text hover:underline"
        >
          {expanded ? "Show fewer" : `Show all ${merged.length}`}
        </button>
      )}
    </fieldset>
  );
}
