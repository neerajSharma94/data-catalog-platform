/**
 * In-browser database for the demo build.
 *
 * The fixture (generated from the real seed script) is fetched once, its timestamps are moved
 * forward so the catalogue looks as fresh as it did when it was seeded, and every change a
 * visitor makes is written to IndexedDB. A revision counter in localStorage lets other tabs
 * notice a write and reload, so optimistic-concurrency conflicts work across tabs too.
 */

import { BASE_PATH } from "@/lib/demo";

import type { DemoState, Fixture, FxDiscovered, FxMetrics } from "./types";

const DB_NAME = "dcp-demo";
const STORE = "kv";
const KEY = "state";
const REV_KEY = "dcp-demo-rev";
const DAY_MS = 86_400_000;
/** Gaps shorter than this (another tab, a reload) keep timestamps exactly as they were saved. */
const REBASE_AFTER_MS = 6 * 3_600_000;
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

interface Persisted {
  fixture: string;
  /** When the state was written. A visitor returning much later gets it moved forward. */
  saved_at: number;
  state: DemoState;
}

let fixture: Fixture | null = null;
let fixturePromise: Promise<Fixture> | null = null;
let state: DemoState | null = null;
let loadedRev: string | null = null;
let metrics: Record<string, FxMetrics> = {};
let sources: Fixture["sources"] = {};
let generation = 0;

/** Bumped whenever the in-memory state is replaced or datasets change (search index cache key). */
export function stateGeneration() {
  return generation;
}

export function touch() {
  generation += 1;
}

function shiftTimestamps(value: unknown, delta: number): unknown {
  if (typeof value === "string") {
    return ISO_TS.test(value) ? new Date(Date.parse(value) + delta).toISOString() : value;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = shiftTimestamps(value[i], delta);
    return value;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const k of Object.keys(obj)) obj[k] = shiftTimestamps(obj[k], delta);
    return obj;
  }
  return value;
}

function utcDay(ms: number) {
  return Math.floor(ms / DAY_MS);
}

export function isoDate(day: number) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

async function loadFixture(): Promise<Fixture> {
  if (fixture) return fixture;
  if (!fixturePromise) {
    fixturePromise = fetch(`${BASE_PATH}/demo-fixture.json`).then(async (res) => {
      if (!res.ok) throw new Error(`Could not load the demo data (${res.status})`);
      return (await res.json()) as Fixture;
    });
  }
  fixture = await fixturePromise;
  const generated = Date.parse(fixture.generated_at);
  const dayShift = utcDay(Date.now()) - utcDay(generated);
  metrics = {};
  for (const [id, m] of Object.entries(fixture.metrics)) {
    const start = utcDay(Date.parse(`${m.start}T00:00:00Z`)) + dayShift;
    metrics[id] = { ...m, start: isoDate(start) };
  }
  sources = fixture.sources;
  return fixture;
}

function freshState(fx: Fixture): DemoState {
  const base: DemoState = structuredClone({
    teams: fx.teams,
    users: fx.users,
    datasets: fx.datasets,
    versions: fx.versions,
    edges: fx.edges,
    checks: fx.checks,
    access_requests: fx.access_requests,
    dashboards: fx.dashboards,
    personal_layouts: [],
    saved_searches: fx.saved_searches,
    notifications: fx.notifications,
    jobs: fx.jobs,
    job_plans: [],
    audit: fx.audit,
    id_pool: { datasets: 0, dashboards: 0 },
    last_dataset_write: null,
  });
  shiftTimestamps(base, Date.now() - Date.parse(fx.generated_at));
  return base;
}

// --------------------------------------------------------------------------- IndexedDB

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
function db() {
  dbPromise ??= openDb();
  return dbPromise;
}

async function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  const conn = await db();
  if (!conn) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = conn.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => resolve(undefined);
      tx.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

function readRev(): string | null {
  try {
    return localStorage.getItem(REV_KEY);
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------- public API

/** The current state, reloaded from IndexedDB first if another tab has written since. */
export async function getState(): Promise<DemoState> {
  const fx = await loadFixture();
  const rev = readRev();
  if (state && rev === loadedRev) return state;
  const saved = await idb<Persisted>("readonly", (s) => s.get(KEY));
  if (saved && saved.fixture === fx.generated_at && typeof saved.saved_at === "number") {
    const gap = Date.now() - saved.saved_at;
    state = (gap > REBASE_AFTER_MS ? shiftTimestamps(saved.state, gap) : saved.state) as DemoState;
  } else {
    state = freshState(fx);
  }
  loadedRev = rev;
  touch();
  return state;
}

/** Persist the in-memory state and tell other tabs about it. */
export async function save(): Promise<void> {
  if (!state || !fixture) return;
  if (!(await db())) return;
  const record: Persisted = { fixture: fixture.generated_at, saved_at: Date.now(), state };
  await idb("readwrite", (s) => s.put(record, KEY));
  const rev = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    localStorage.setItem(REV_KEY, rev);
    loadedRev = rev;
  } catch {
    /* storage disabled: changes still live for this tab */
  }
}

/** Throw away the visitor's changes; the next request starts from the fixture again. */
export async function resetDemo(): Promise<void> {
  await idb("readwrite", (s) => s.delete(KEY));
  state = null;
  try {
    localStorage.setItem(REV_KEY, `reset-${Date.now().toString(36)}`);
  } catch {
    /* ignore */
  }
}

export function metricsFor(datasetId: string): FxMetrics | undefined {
  return metrics[datasetId];
}

export function sourceSnapshot(name: string): { schemas: string[]; items: FxDiscovered[] } | undefined {
  return sources[name];
}

export function sourceNames(): string[] {
  return Object.keys(sources);
}

export function todayDay() {
  return utcDay(Date.now());
}

export function dayOf(iso: string) {
  return utcDay(Date.parse(`${iso}T00:00:00Z`));
}
