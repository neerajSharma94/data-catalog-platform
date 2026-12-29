"use client";

import { useParams } from "next/navigation";
import { createContext, useContext } from "react";

const RouteIdContext = createContext<string | null>(null);

/**
 * Provides the `[id]` route segment when a page is rendered outside its own route: the demo's
 * static 404 page uses it to show datasets and dashboards created in the browser.
 */
export const RouteIdProvider = RouteIdContext.Provider;

/** The `[id]` param of the current dynamic route. */
export function useRouteId(): string {
  const params = useParams<{ id: string }>();
  return useContext(RouteIdContext) ?? params.id;
}
