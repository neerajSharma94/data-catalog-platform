"use client";

import { X } from "lucide-react";
import { useState } from "react";

import { SERIES_COLORS } from "@/components/charts/metric-chart";
import { Highlight } from "@/components/ui/highlight";
import { Input } from "@/components/ui/primitives";
import { useDebounced } from "@/hooks/use-debounced";
import { useDataset, useSuggest } from "@/lib/queries";

function Chip({
  id,
  index,
  onRemove,
  showColor,
}: {
  id: string;
  index: number;
  onRemove: () => void;
  showColor: boolean;
}) {
  const { data } = useDataset(id);
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface-2 py-0.5 pl-2 pr-1 text-xs">
      {showColor && (
        <span
          className="h-0.5 w-3 shrink-0 rounded-full"
          style={{ background: SERIES_COLORS[index % 8] }}
          aria-hidden
        />
      )}
      <span className="truncate">{data?.title ?? "Loading…"}</span>
      <button type="button" onClick={onRemove} className="rounded p-0.5 text-muted hover:text-fg" aria-label="Remove">
        <X className="size-3" />
      </button>
    </span>
  );
}

/** Search-as-you-type dataset picker backed by the suggest endpoint. */
export function DatasetPicker({
  value,
  onChange,
  max,
  id,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  max: number;
  id?: string;
}) {
  const [q, setQ] = useState("");
  const debounced = useDebounced(q, 150);
  const { data } = useSuggest(debounced);
  const full = value.length >= max;
  const options = (data ?? []).filter((s) => !value.includes(s.id));
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((v, i) => (
            <Chip
              key={v}
              id={v}
              index={i}
              showColor={max > 1}
              onRemove={() => onChange(value.filter((x) => x !== v))}
            />
          ))}
        </div>
      )}
      {!full && (
        <div className="relative">
          <Input
            id={id}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={max > 1 ? `Search datasets (up to ${max})` : "Search datasets"}
            autoComplete="off"
          />
          {q && options.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg">
              {options.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onChange(max === 1 ? [s.id] : [...value, s.id]);
                      setQ("");
                    }}
                    className="w-full rounded-md px-2 py-1.5 text-left hover:bg-surface-2"
                  >
                    <span className="block truncate text-[13px]">
                      <Highlight html={s.title_highlight ?? s.title} />
                    </span>
                    <span className="block truncate font-mono text-[11px] text-muted">{s.urn}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
