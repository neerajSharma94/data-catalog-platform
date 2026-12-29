"use client";

import { BadgeCheck, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { Highlight } from "@/components/ui/highlight";
import { useDebounced } from "@/hooks/use-debounced";
import { cn } from "@/lib/format";
import { useSuggest } from "@/lib/queries";

/** Global search-as-you-type box: suggestions from OpenSearch, Enter runs a full search. */
export function SearchBox({ autoFocus = false }: { autoFocus?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const debounced = useDebounced(value, 150);
  const { data } = useSuggest(debounced);
  const listId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const suggestions = value.trim() ? (data ?? []) : [];

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  function go(path: string) {
    setOpen(false);
    setValue("");
    router.push(path);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, suggestions.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (active >= 0 && suggestions[active]) go(`/datasets/${suggestions[active].id}`);
      else if (value.trim()) go(`/search?q=${encodeURIComponent(value.trim())}`);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div ref={wrapper} className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" />
      <input
        role="combobox"
        aria-expanded={open && suggestions.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        aria-label="Search datasets"
        autoFocus={autoFocus}
        value={value}
        placeholder="Search datasets, columns, tags…"
        onChange={(e) => {
          setValue(e.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="h-9 w-full rounded-lg border border-border bg-surface-2 pl-9 pr-3 text-sm placeholder:text-subtle focus:border-accent focus:bg-surface focus:outline-none focus:ring-2 focus:ring-ring/40"
      />
      {open && suggestions.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 top-11 z-50 overflow-hidden rounded-xl border border-border bg-surface py-1 shadow-xl"
        >
          {suggestions.map((s, i) => (
            <li
              key={s.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                go(`/datasets/${s.id}`);
              }}
              onMouseEnter={() => setActive(i)}
              className={cn("flex cursor-pointer items-center gap-3 px-3 py-2", i === active && "bg-surface-2")}
            >
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 text-[13px] font-medium">
                  <span className="truncate">
                    <Highlight html={s.title_highlight ?? s.title} />
                  </span>
                  {s.certified && <BadgeCheck className="size-3.5 shrink-0 text-accent-text" aria-label="Certified" />}
                </p>
                <p className="truncate font-mono text-[11px] text-muted">{s.urn}</p>
              </div>
              <span className="shrink-0 text-[11px] text-subtle">{s.domain}</span>
            </li>
          ))}
          <li
            role="option"
            aria-selected={false}
            onMouseDown={(e) => {
              e.preventDefault();
              go(`/search?q=${encodeURIComponent(value.trim())}`);
            }}
            className="cursor-pointer border-t border-border px-3 py-2 text-[13px] text-accent-text hover:bg-surface-2"
          >
            See all results for “{value.trim()}”
          </li>
        </ul>
      )}
    </div>
  );
}
