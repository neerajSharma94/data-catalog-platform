"use client";

import { useQueryClient } from "@tanstack/react-query";
import { BellOff, CheckCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { Popover } from "radix-ui";

import { api } from "@/lib/api";
import { cn, timeAgo } from "@/lib/format";
import { qk, useNotifications, useUnreadCount } from "@/lib/queries";

export function NotificationsPopover({ trigger }: { trigger: React.ReactNode }) {
  const unread = useUnreadCount();
  const list = useNotifications();
  const qc = useQueryClient();
  const router = useRouter();
  const count = unread.data?.count ?? 0;

  async function open(id: string, link: string | null, read: boolean) {
    if (!read) await api(`/notifications/${id}/read`, { method: "POST" });
    await qc.invalidateQueries({ queryKey: qk.notifications });
    if (link) router.push(link);
  }

  async function markAll() {
    await api("/notifications/read-all", { method: "POST" });
    await qc.invalidateQueries({ queryKey: qk.notifications });
  }

  return (
    <Popover.Root onOpenChange={(o) => o && void list.refetch()}>
      <Popover.Trigger
        className="relative rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-fg"
        aria-label={count ? `Notifications, ${count} unread` : "Notifications"}
      >
        {trigger}
        {count > 0 && (
          <span className="absolute right-1 top-1 flex min-w-4 items-center justify-center rounded-full bg-critical px-1 text-[10px] font-semibold leading-4 text-white">
            {count > 9 ? "9+" : count}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="z-50 w-[360px] max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-surface shadow-xl"
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <p className="text-sm font-semibold">Notifications</p>
            {count > 0 && (
              <button onClick={markAll} className="flex items-center gap-1 text-xs text-accent-text hover:underline">
                <CheckCheck className="size-3.5" /> Mark all read
              </button>
            )}
          </div>
          <ul className="max-h-[420px] overflow-y-auto">
            {(list.data ?? []).length === 0 && (
              <li className="flex flex-col items-center gap-2 px-4 py-10 text-[13px] text-muted">
                <BellOff className="size-5" /> You&apos;re all caught up
              </li>
            )}
            {(list.data ?? []).map((n) => (
              <li key={n.id}>
                <Popover.Close asChild>
                  <button
                    onClick={() => void open(n.id, n.link, !!n.read_at)}
                    className={cn(
                      "flex w-full gap-3 border-b border-border px-4 py-3 text-left last:border-0 hover:bg-surface-2",
                    )}
                  >
                    <span
                      className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read_at ? "bg-transparent" : "bg-accent")}
                      aria-hidden
                    />
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium">{n.title}</span>
                      {n.body && <span className="mt-0.5 block line-clamp-2 text-xs text-muted">{n.body}</span>}
                      <span className="mt-1 block text-[11px] text-subtle">{timeAgo(n.created_at)}</span>
                    </span>
                  </button>
                </Popover.Close>
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
