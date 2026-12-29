"use client";

import { Command } from "cmdk";
import {
  BadgeCheck,
  ClipboardCheck,
  Clock,
  Gauge,
  Home,
  LayoutDashboard,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Table2,
  UploadCloud,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { toast } from "sonner";

import { useDebounced } from "@/hooks/use-debounced";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useSuggest } from "@/lib/queries";
import { useRecent } from "@/lib/recent";
import { useTheme } from "@/lib/theme";

const itemClass =
  "flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] text-fg data-[selected=true]:bg-surface-2";
const groupClass =
  "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-subtle";

/** ⌘K command palette: jump to datasets (live search), pages and actions from the keyboard. */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const { hasRole, logout } = useAuth();
  const { toggle } = useTheme();
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query, 120);
  const suggestions = useSuggest(debounced);
  const recent = useRecent();

  const close = (o: boolean) => {
    if (!o) setQuery("");
    onOpenChange(o);
  };

  const run = (fn: () => void) => {
    close(false);
    fn();
  };

  const pages = [
    { label: "Home", href: "/", icon: Home },
    { label: "Search datasets", href: "/search", icon: Search },
    { label: "Dashboards", href: "/dashboards", icon: LayoutDashboard },
    { label: "Data quality", href: "/quality", icon: Gauge },
    { label: "Ingestion jobs", href: "/ingestion", icon: UploadCloud },
    { label: "Access requests", href: "/access-requests", icon: ClipboardCheck },
    ...(hasRole("admin") ? [{ label: "Admin", href: "/admin", icon: Settings }] : []),
  ];

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed left-1/2 top-[12vh] z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-surface shadow-2xl">
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <Dialog.Description className="sr-only">Search datasets, pages and actions</Dialog.Description>
          <Command label="Command palette" shouldFilter={false} loop>
            <div className="flex items-center gap-2 border-b border-border px-4">
              <Search className="size-4 text-subtle" />
              <Command.Input
                value={query}
                onValueChange={setQuery}
                placeholder="Search datasets or type a command…"
                className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-subtle"
              />
            </div>
            <Command.List className="max-h-[420px] overflow-y-auto p-2">
              <Command.Empty className="px-3 py-8 text-center text-[13px] text-muted">No matches.</Command.Empty>
              {query.trim() && (suggestions.data ?? []).length > 0 && (
                <Command.Group heading="Datasets" className={groupClass}>
                  {(suggestions.data ?? []).map((s) => (
                    <Command.Item
                      key={s.id}
                      value={`ds-${s.id}`}
                      onSelect={() => run(() => router.push(`/datasets/${s.id}`))}
                      className={itemClass}
                    >
                      <Table2 className="size-4 text-muted" />
                      <span className="truncate">{s.title}</span>
                      {s.certified && <BadgeCheck className="size-3.5 text-accent-text" />}
                      <span className="ml-auto truncate font-mono text-[11px] text-subtle">{s.urn}</span>
                    </Command.Item>
                  ))}
                  <Command.Item
                    value="search-all"
                    onSelect={() => run(() => router.push(`/search?q=${encodeURIComponent(query)}`))}
                    className={itemClass}
                  >
                    <Search className="size-4 text-muted" /> Search for “{query}”
                  </Command.Item>
                </Command.Group>
              )}
              {!query.trim() && recent.length > 0 && (
                <Command.Group heading="Recently viewed" className={groupClass}>
                  {recent.map((r) => (
                    <Command.Item
                      key={r.id}
                      value={`recent-${r.id}`}
                      onSelect={() => run(() => router.push(`/datasets/${r.id}`))}
                      className={itemClass}
                    >
                      <Clock className="size-4 text-muted" />
                      <span className="truncate">{r.title}</span>
                      <span className="ml-auto truncate font-mono text-[11px] text-subtle">{r.urn}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              <Command.Group heading="Go to" className={groupClass}>
                {pages
                  .filter((p) => !query || p.label.toLowerCase().includes(query.toLowerCase()))
                  .map((p) => (
                    <Command.Item
                      key={p.href}
                      value={`page-${p.href}`}
                      onSelect={() => run(() => router.push(p.href))}
                      className={itemClass}
                    >
                      <p.icon className="size-4 text-muted" /> {p.label}
                    </Command.Item>
                  ))}
              </Command.Group>
              <Command.Group heading="Actions" className={groupClass}>
                {[
                  ...(hasRole("steward")
                    ? [
                        { label: "Register a dataset", icon: Plus, fn: () => router.push("/datasets/new") },
                        { label: "Scan a source", icon: UploadCloud, fn: () => router.push("/ingestion?new=1") },
                      ]
                    : []),
                  { label: "New dashboard", icon: LayoutDashboard, fn: () => router.push("/dashboards?new=1") },
                  ...(hasRole("admin")
                    ? [
                        {
                          label: "Rebuild search index",
                          icon: RefreshCw,
                          fn: () =>
                            void api("/admin/reindex", { method: "POST" }).then(() =>
                              toast.success("Reindex queued — follow it on the Ingestion page"),
                            ),
                        },
                      ]
                    : []),
                  { label: "Toggle dark mode", icon: Moon, fn: toggle },
                  { label: "Sign out", icon: LogOut, fn: () => void logout().then(() => router.replace("/login")) },
                ]
                  .filter((a) => !query || a.label.toLowerCase().includes(query.toLowerCase()))
                  .map((a) => (
                    <Command.Item
                      key={a.label}
                      value={`action-${a.label}`}
                      onSelect={() => run(a.fn)}
                      className={itemClass}
                    >
                      <a.icon className="size-4 text-muted" /> {a.label}
                    </Command.Item>
                  ))}
              </Command.Group>
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
