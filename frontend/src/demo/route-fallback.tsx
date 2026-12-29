"use client";

import { useSyncExternalStore } from "react";

import { DashboardPage } from "@/app/(app)/dashboards/[id]/dashboard-view";
import { LineageFullscreenPage } from "@/app/(app)/datasets/[id]/lineage/lineage-view";
import { DatasetPage } from "@/app/(app)/datasets/[id]/dataset-view";
import { AppShell } from "@/components/shell/app-shell";
import { Spinner } from "@/components/ui/primitives";
import { BASE_PATH } from "@/lib/demo";
import { RouteIdProvider } from "@/lib/route-id";

/**
 * GitHub Pages serves 404.html for any path it has no file for. The static export only has
 * pages for the seeded datasets and dashboards, so this renders the right page client-side
 * for ones created in the browser (e.g. /datasets/<new id>/), keeping deep links working.
 */
const ROUTES: [RegExp, () => React.ReactNode][] = [
  [/^\/datasets\/([^/]+)\/lineage\/?$/, () => <LineageFullscreenPage />],
  [/^\/datasets\/([^/]+)\/?$/, () => <DatasetPage />],
  [/^\/dashboards\/([^/]+)\/?$/, () => <DashboardPage />],
];

const noop = () => () => {};

export function DemoRouteFallback({ notFound }: { notFound: React.ReactNode }) {
  const pathname = useSyncExternalStore(
    noop,
    () => window.location.pathname,
    () => null,
  );
  if (pathname === null) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner className="size-6" />
      </div>
    );
  }
  const path = pathname.startsWith(BASE_PATH) ? pathname.slice(BASE_PATH.length) : pathname;
  for (const [pattern, render] of ROUTES) {
    const match = pattern.exec(path);
    if (match && match[1] !== "new") {
      return (
        <RouteIdProvider value={decodeURIComponent(match[1])}>
          <AppShell>{render()}</AppShell>
        </RouteIdProvider>
      );
    }
  }
  return notFound;
}
