"use client";

import { useMemo, useSyncExternalStore } from "react";

/** Recently viewed datasets, kept in localStorage for the command palette and home page. */
export interface RecentDataset {
  id: string;
  title: string;
  urn: string;
}

const KEY = "dcp-recent-datasets";
const EVENT = "dcp-recent-change";

function read(): string {
  try {
    return localStorage.getItem(KEY) ?? "[]";
  } catch {
    return "[]";
  }
}

function parse(raw: string): RecentDataset[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? (value as RecentDataset[]) : [];
  } catch {
    return [];
  }
}

export function getRecent(): RecentDataset[] {
  return typeof window === "undefined" ? [] : parse(read());
}

export function pushRecent(item: RecentDataset) {
  const next = [item, ...getRecent().filter((r) => r.id !== item.id)].slice(0, 8);
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(callback: () => void) {
  window.addEventListener(EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

/** Reactive list of recently viewed datasets (empty during SSR). */
export function useRecent(): RecentDataset[] {
  const raw = useSyncExternalStore(subscribe, read, () => "[]");
  return useMemo(() => parse(raw), [raw]);
}
