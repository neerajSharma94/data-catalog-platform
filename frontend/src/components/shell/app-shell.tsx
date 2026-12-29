"use client";

import {
  Bell,
  ClipboardCheck,
  Database,
  Gauge,
  Home,
  LayoutDashboard,
  LogOut,
  Menu as MenuIcon,
  Moon,
  Search,
  Settings,
  Sun,
  UploadCloud,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { CommandPalette } from "@/components/shell/command-palette";
import { NotificationsPopover } from "@/components/shell/notifications";
import { SearchBox } from "@/components/shell/search-box";
import { Menu } from "@/components/ui/overlays";
import { Avatar, Kbd, Spinner } from "@/components/ui/primitives";
import { useAuth } from "@/lib/auth";
import { cn, humanize } from "@/lib/format";
import { useOverview } from "@/lib/queries";
import { useTheme } from "@/lib/theme";

const NAV = [
  { href: "/", label: "Home", icon: Home },
  { href: "/search", label: "Search", icon: Search },
  { href: "/dashboards", label: "Dashboards", icon: LayoutDashboard },
  { href: "/quality", label: "Data quality", icon: Gauge },
  { href: "/ingestion", label: "Ingestion", icon: UploadCloud },
  { href: "/access-requests", label: "Access requests", icon: ClipboardCheck, badge: "access" as const },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, status, logout, hasRole } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const { theme, toggle } = useTheme();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const overview = useOverview(status === "authenticated");

  useEffect(() => {
    if (status === "anonymous") router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [status, router, pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Close the mobile drawer on navigation (adjusting state during render, not in an effect).
  const [navPath, setNavPath] = useState(pathname);
  if (navPath !== pathname) {
    setNavPath(pathname);
    setMobileNav(false);
  }

  if (status !== "authenticated" || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner className="size-6" />
      </div>
    );
  }

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
  const nav = hasRole("admin") ? [...NAV, { href: "/admin", label: "Admin", icon: Settings }] : NAV;
  const pending = overview.data?.pending_access_requests ?? 0;

  const sidebar = (
    <nav className="flex h-full flex-col gap-1 p-3" aria-label="Main">
      <Link href="/" className="mb-4 flex items-center gap-2 px-2 py-1.5">
        <span className="flex size-7 items-center justify-center rounded-lg bg-accent text-white">
          <Database className="size-4" />
        </span>
        <span className="text-[15px] font-semibold tracking-tight">Data Catalog</span>
      </Link>
      {nav.map((item) => {
        const Icon = item.icon;
        const active = isActive(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors",
              active ? "bg-accent-soft text-accent-text" : "text-muted hover:bg-surface-2 hover:text-fg",
            )}
          >
            <Icon className="size-4" aria-hidden />
            <span className="flex-1">{item.label}</span>
            {"badge" in item && pending > 0 && (
              <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white">{pending}</span>
            )}
          </Link>
        );
      })}
      <div className="mt-auto rounded-lg border border-border bg-surface-2/60 p-3">
        <div className="flex items-center gap-2">
          <Avatar name={user.full_name} size="md" />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium">{user.full_name}</p>
            <p className="truncate text-xs text-muted">
              {humanize(user.role)}
              {user.team ? ` · ${user.team.name}` : ""}
            </p>
          </div>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[232px_1fr]">
      <aside className="sticky top-0 hidden h-screen border-r border-border bg-surface lg:block">{sidebar}</aside>
      {mobileNav && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMobileNav(false)} />
          <aside className="absolute inset-y-0 left-0 w-64 border-r border-border bg-surface">
            <button
              className="absolute right-2 top-3 rounded-md p-1.5 text-muted"
              onClick={() => setMobileNav(false)}
              aria-label="Close navigation"
            >
              <X className="size-4" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-surface/90 px-4 backdrop-blur lg:px-6">
          <button
            className="rounded-md p-1.5 text-muted hover:bg-surface-2 lg:hidden"
            onClick={() => setMobileNav(true)}
            aria-label="Open navigation"
          >
            <MenuIcon className="size-5" />
          </button>
          <div className="min-w-0 flex-1 max-w-xl">
            <SearchBox />
          </div>
          <button
            onClick={() => setPaletteOpen(true)}
            className="hidden items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-muted hover:bg-surface-2 md:flex"
            aria-label="Open command palette"
          >
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
          </button>
          <div className="ml-auto flex items-center gap-1">
            <NotificationsPopover trigger={<Bell className="size-[18px]" />} />
            <button
              onClick={toggle}
              className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-fg"
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              {theme === "dark" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
            </button>
            <Menu
              trigger={
                <button className="ml-1 rounded-full" aria-label="Account menu">
                  <Avatar name={user.full_name} size="md" />
                </button>
              }
              items={[
                { label: `Signed in as ${user.email}`, onSelect: () => {} },
                "separator",
                {
                  label: "Sign out",
                  icon: <LogOut className="size-4" />,
                  onSelect: () => void logout().then(() => router.replace("/login")),
                },
              ]}
            />
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 lg:px-8">{children}</main>
      </div>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}
