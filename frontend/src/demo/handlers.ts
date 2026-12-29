/**
 * The demo's API: the FastAPI routers re-implemented over the in-browser state, with the same
 * response shapes, permission rules, error codes and side effects (versions, audit entries,
 * notifications). Ported from backend/app/api/*.py.
 */

import type { LayoutItem, Role, TileConfig } from "@/lib/types";

import { freshnessStatus, impactAnalysis, lineageGraph, MAX_DEPTH, slaHours, wouldCreateCycle } from "./lineage";
import { evaluate, latestMetrics, rollup } from "./quality";
import { poolId, POOL_SIZE, type PoolKind } from "./ids";
import { search, suggest, FACETS } from "./search";
import { dayOf, isoDate, metricsFor, sourceNames, sourceSnapshot, todayDay, touch } from "./store";
import { detectPii, humanise } from "./text";
import type {
  DemoState,
  FxAccessRequest,
  FxChange,
  FxCheck,
  FxColumn,
  FxColumnIn,
  FxDashboard,
  FxDataset,
  FxDiscovered,
  FxJob,
  FxSavedSearch,
  FxUser,
} from "./types";

export const DEMO_PASSWORD = "catalog-demo";

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const notFound = (m: string) => new HttpError(404, "not_found", m);
const conflict = (m: string, details: Record<string, unknown> = {}) => new HttpError(409, "conflict", m, details);
const forbidden = (m: string) => new HttpError(403, "forbidden", m);
const invalid = (m: string) => new HttpError(422, "validation_failed", m);
export const unauthorized = (m: string) => new HttpError(401, "unauthorized", m);

export interface Ctx {
  state: DemoState;
  user: FxUser;
  query: URLSearchParams;
  body: unknown;
  params: string[];
  now: number;
  /** Set by handlers that change state, so the server persists it. */
  changed: boolean;
}

type Json = Record<string, unknown>;
type Handler = (ctx: Ctx) => unknown;

// --------------------------------------------------------------------------- helpers

const uuid = () => crypto.randomUUID();

/** Next id for a new dataset or dashboard: a prerendered one while the pool lasts. */
function newId(ctx: Ctx, kind: PoolKind) {
  const pool = (ctx.state.id_pool ??= { datasets: 0, dashboards: 0 });
  const taken = new Set((kind === "datasets" ? ctx.state.datasets : ctx.state.dashboards).map((x) => x.id));
  while (pool[kind] < POOL_SIZE[kind]) {
    pool[kind] += 1;
    const id = poolId(kind, pool[kind]);
    if (!taken.has(id)) return id;
  }
  return uuid();
}
const iso = (ms: number) => new Date(ms).toISOString();
const RANK: Record<Role, number> = { viewer: 0, steward: 1, admin: 2 };

function requireRole(ctx: Ctx, minimum: Role) {
  if (RANK[ctx.user.role] < RANK[minimum]) throw forbidden(`Requires role '${minimum}' or higher`);
}

const isAdmin = (u: FxUser) => u.role === "admin";
const canManage = (u: FxUser, d: FxDataset) => isAdmin(u) || (u.role === "steward" && u.team_id === d.owner_team_id);

function ensureCanManage(u: FxUser, d: FxDataset) {
  if (!canManage(u, d)) throw forbidden("Only stewards of the owning team (or admins) can modify this dataset");
}

function body<T = Json>(ctx: Ctx): T {
  return (ctx.body ?? {}) as T;
}

function intParam(ctx: Ctx, key: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const raw = ctx.query.get(key);
  const n = raw === null || raw === "" ? fallback : Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw invalid(`${key}: must be an integer between ${min} and ${max}`);
  return n;
}

function page<T>(items: T[], ctx: Ctx, defaultSize = 25, maxSize = 100) {
  const p = intParam(ctx, "page", 1);
  const size = intParam(ctx, "size", defaultSize, 1, maxSize);
  return { items: items.slice((p - 1) * size, p * size), total: items.length, page: p, size };
}

function team(state: DemoState, id: string | null) {
  return id ? state.teams.find((t) => t.id === id) : undefined;
}

function teamRef(state: DemoState, id: string | null) {
  const t = team(state, id);
  return t ? { id: t.id, slug: t.slug, name: t.name } : null;
}

function userById(state: DemoState, id: string | null) {
  return id ? state.users.find((u) => u.id === id) : undefined;
}

function userRef(state: DemoState, id: string | null) {
  const u = userById(state, id);
  return u ? { id: u.id, full_name: u.full_name, email: u.email } : null;
}

export function userOut(state: DemoState, u: FxUser) {
  return {
    id: u.id,
    email: u.email,
    full_name: u.full_name,
    role: u.role,
    team: teamRef(state, u.team_id),
    is_active: u.is_active,
    last_login_at: u.last_login_at,
    created_at: u.created_at,
  };
}

function getDataset(state: DemoState, id: string) {
  const d = state.datasets.find((x) => x.id === id);
  if (!d) throw notFound("Dataset not found");
  return d;
}

function audit(ctx: Ctx, action: string, entityType: string, entityId: string, details: Json = {}) {
  const id = ctx.state.audit.reduce((m, a) => Math.max(m, a.id), 0) + 1;
  ctx.state.audit.push({
    id,
    actor_id: ctx.user?.id ?? null,
    action,
    entity_type: entityType,
    entity_id: entityId,
    details,
    created_at: iso(ctx.now),
  });
}

function notify(ctx: Ctx, userId: string, kind: string, title: string, bodyText: string, link: string | null) {
  ctx.state.notifications.push({
    id: uuid(),
    user_id: userId,
    kind,
    title,
    body: bodyText,
    link,
    read_at: null,
    created_at: iso(ctx.now),
  });
}

function datasetChanged(ctx: Ctx) {
  ctx.state.last_dataset_write = iso(ctx.now);
  touch();
}

// --------------------------------------------------------------------------- datasets

function summary(state: DemoState, d: FxDataset) {
  return {
    id: d.id,
    urn: d.urn,
    name: d.name,
    title: d.title,
    domain: d.domain,
    owner_team: teamRef(state, d.owner_team_id),
    tags: [...d.tags],
    dataset_type: d.dataset_type,
    source_system: d.source_system,
    update_frequency: d.update_frequency,
    quality_status: d.quality_status,
    freshness_status: freshnessStatus(d.update_frequency, d.last_refreshed_at),
    certified: d.certified,
    has_pii: d.columns.some((c) => c.is_pii),
    row_count: d.row_count,
    last_refreshed_at: d.last_refreshed_at,
    updated_at: d.updated_at,
  };
}

function datasetOut(state: DemoState, d: FxDataset, user: FxUser) {
  const ups = state.edges.filter((e) => e.downstream_id === d.id).length;
  const downs = state.edges.filter((e) => e.upstream_id === d.id).length;
  const manage = canManage(user, d);
  return {
    ...summary(state, d),
    description: d.description,
    version: d.version,
    certified_at: d.certified_at,
    certified_by: userRef(state, d.certified_by_id),
    columns: d.columns.map((c) => ({ ...c })),
    created_at: d.created_at,
    permissions: { can_edit: manage, can_certify: manage, can_delete: isAdmin(user) },
    upstream_count: ups,
    downstream_count: downs,
    open_access_request: state.access_requests.some(
      (r) => r.dataset_id === d.id && r.requester_id === user.id && r.status === "pending",
    ),
  };
}

const TRACKED_FIELDS = [
  "title",
  "description",
  "domain",
  "tags",
  "dataset_type",
  "update_frequency",
  "owner_team",
  "certified",
] as const;
const COLUMN_FIELDS = ["data_type", "description", "is_pii", "pii_category", "nullable", "is_primary_key"] as const;

type Snapshot = Json & { columns: Json[] };

function snapshot(state: DemoState, d: FxDataset): Snapshot {
  return {
    urn: d.urn,
    name: d.name,
    title: d.title,
    description: d.description,
    domain: d.domain,
    tags: [...d.tags],
    dataset_type: d.dataset_type,
    update_frequency: d.update_frequency,
    source_system: d.source_system,
    owner_team: team(state, d.owner_team_id)?.slug ?? null,
    certified: d.certified,
    columns: d.columns.map((c) => ({ name: c.name, ...Object.fromEntries(COLUMN_FIELDS.map((f) => [f, c[f]])) })),
  };
}

function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Port of services.datasets.diff_snapshots. */
export function diffSnapshots(old: Snapshot, next: Snapshot): FxChange[] {
  const changes: FxChange[] = [];
  for (const f of TRACKED_FIELDS) if (!same(old[f], next[f])) changes.push({ field: f, old: old[f], new: next[f] });
  const oldCols = new Map(old.columns.map((c) => [c.name as string, c]));
  const newCols = new Map(next.columns.map((c) => [c.name as string, c]));
  for (const [name, c] of newCols)
    if (!oldCols.has(name)) changes.push({ field: `columns.${name}`, old: null, new: c });
  for (const [name, c] of oldCols)
    if (!newCols.has(name)) changes.push({ field: `columns.${name}`, old: c, new: null });
  for (const name of [...oldCols.keys()].filter((n) => newCols.has(n)).sort()) {
    for (const f of COLUMN_FIELDS) {
      const a = oldCols.get(name)![f];
      const b = newCols.get(name)![f];
      if (!same(a, b)) changes.push({ field: `columns.${name}.${f}`, old: a, new: b });
    }
  }
  const key = (c: FxChange) => `${c.field.startsWith("columns.") ? 1 : 0}${c.field}`;
  return changes.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Port of services.datasets.summarise: "Changed tags and 2 columns". */
export function summarise(changes: FxChange[]): string {
  if (!changes.length) return "No changes";
  const parts = [...new Set(changes.map((c) => c.field.split(".")[0]))]
    .filter((p) => p !== "columns")
    .sort()
    .map((p) => p.replace(/_/g, " "));
  const touched = new Set(changes.filter((c) => c.field.startsWith("columns.")).map((c) => c.field.split(".")[1]));
  if (touched.size) parts.push(`${touched.size} column${touched.size !== 1 ? "s" : ""}`);
  const joined = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Changed ${joined}`;
}

const TAG = /^[a-z0-9][a-z0-9-]{0,47}$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const TYPES = ["table", "view", "stream", "file", "api", "model"];
const FREQUENCIES = ["realtime", "hourly", "daily", "weekly", "monthly", "ad_hoc"];

function normaliseTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) throw invalid("tags: must be a list");
  if (tags.length > 20) throw invalid("tags: at most 20 tags");
  const out: string[] = [];
  for (const raw of tags) {
    const tag = String(raw).trim().toLowerCase().replace(/ /g, "-");
    if (!TAG.test(tag))
      throw invalid(`tags: Value error, Invalid tag '${raw}': use lowercase letters, digits and dashes`);
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

function columnsIn(raw: unknown): FxColumnIn[] {
  if (!Array.isArray(raw)) throw invalid("columns: must be a list");
  return raw.map((c: Json, i) => {
    const name = String(c.name ?? "").trim();
    const dataType = String(c.data_type ?? "").trim();
    if (!name) throw invalid(`columns.${i}.name: String should have at least 1 character`);
    if (!dataType) throw invalid(`columns.${i}.data_type: String should have at least 1 character`);
    return {
      name,
      data_type: dataType,
      description: String(c.description ?? ""),
      is_pii: !!c.is_pii,
      pii_category: (c.pii_category as string | null | undefined) ?? null,
      nullable: c.nullable === undefined ? true : !!c.nullable,
      is_primary_key: !!c.is_primary_key,
    };
  });
}

function applyColumns(d: FxDataset, columns: FxColumnIn[]) {
  const existing = new Map(d.columns.map((c) => [c.name, c]));
  d.columns = columns.map((col, ordinal): FxColumn => {
    const current = existing.get(col.name);
    const piiCategory = col.is_pii ? col.pii_category || "personal" : null;
    return { id: current?.id ?? uuid(), ...col, pii_category: piiCategory, ordinal };
  });
}

function writeVersion(ctx: Ctx, d: FxDataset, changeType: string, changes: FxChange[], text: string) {
  ctx.state.versions.push({
    id: uuid(),
    dataset_id: d.id,
    version: d.version,
    change_type: changeType,
    summary: text,
    changes,
    changed_by_id: ctx.user?.id ?? null,
    changed_at: iso(ctx.now),
  });
}

interface CreatePayload {
  name: string;
  title: string;
  description: string;
  domain: string;
  tags: string[];
  dataset_type: FxDataset["dataset_type"];
  source_system: string;
  update_frequency: FxDataset["update_frequency"];
  owner_team_id: string;
  columns: FxColumnIn[];
}

function validateCreate(raw: Json): CreatePayload {
  const name = String(raw.name ?? "");
  const source = String(raw.source_system ?? "");
  const title = String(raw.title ?? "").trim();
  const domain = String(raw.domain ?? "")
    .trim()
    .toLowerCase();
  if (!IDENT.test(name))
    throw invalid("name: Value error, Must be an identifier (letters, digits, underscores, dashes)");
  if (!IDENT.test(source))
    throw invalid("source_system: Value error, Must be an identifier (letters, digits, underscores, dashes)");
  if (!title) throw invalid("title: String should have at least 1 character");
  if (!domain) throw invalid("domain: String should have at least 1 character");
  const type = String(raw.dataset_type ?? "table");
  const freq = String(raw.update_frequency ?? "daily");
  if (!TYPES.includes(type)) throw invalid(`dataset_type: Input should be ${TYPES.join(", ")}`);
  if (!FREQUENCIES.includes(freq)) throw invalid(`update_frequency: Input should be ${FREQUENCIES.join(", ")}`);
  return {
    name,
    title,
    description: String(raw.description ?? ""),
    domain,
    tags: normaliseTags(raw.tags ?? []),
    dataset_type: type as FxDataset["dataset_type"],
    source_system: source,
    update_frequency: freq as FxDataset["update_frequency"],
    owner_team_id: String(raw.owner_team_id ?? ""),
    columns: columnsIn(raw.columns ?? []),
  };
}

function createDataset(
  ctx: Ctx,
  data: CreatePayload,
  opts: { urn?: string; rowCount?: number | null; refreshed?: string | null } = {},
): FxDataset {
  const urn = (opts.urn ?? `${data.source_system}.${data.name}`).toLowerCase();
  if (ctx.state.datasets.some((d) => d.urn === urn))
    throw conflict(`A dataset with URN '${urn}' already exists`, { urn });
  if (!team(ctx.state, data.owner_team_id)) throw notFound("Owner team not found");
  const now = iso(ctx.now);
  const d: FxDataset = {
    id: newId(ctx, "datasets"),
    urn,
    name: data.name,
    title: data.title,
    description: data.description,
    domain: data.domain,
    owner_team_id: data.owner_team_id,
    tags: data.tags,
    dataset_type: data.dataset_type,
    source_system: data.source_system,
    update_frequency: data.update_frequency,
    quality_status: "unknown",
    certified: false,
    certified_at: null,
    certified_by_id: null,
    row_count: opts.rowCount ?? null,
    last_refreshed_at: opts.refreshed ?? null,
    version: 1,
    created_at: now,
    updated_at: now,
    columns: [],
  };
  applyColumns(d, data.columns);
  ctx.state.datasets.push(d);
  writeVersion(ctx, d, "create", [], "Dataset registered");
  audit(ctx, "dataset.create", "dataset", d.id, { urn });
  datasetChanged(ctx);
  return d;
}

type Fields = Partial<
  Pick<FxDataset, "title" | "description" | "domain" | "tags" | "dataset_type" | "update_frequency" | "owner_team_id">
> &
  Partial<Pick<FxDataset, "certified" | "certified_at" | "certified_by_id">>;

function updateDataset(
  ctx: Ctx,
  d: FxDataset,
  fields: Fields,
  opts: { columns?: FxColumnIn[] | null; expectedVersion?: number | null; changeType?: string; summary?: string } = {},
): FxChange[] {
  if (opts.expectedVersion !== undefined && opts.expectedVersion !== null && opts.expectedVersion !== d.version) {
    throw conflict("Dataset was modified by someone else. Reload and try again.", { current_version: d.version });
  }
  const before = snapshot(ctx.state, d);
  Object.assign(d, fields);
  if (opts.columns) applyColumns(d, opts.columns);
  const after = snapshot(ctx.state, d);
  const changes = diffSnapshots(before, after);
  if (!changes.length) return [];
  const changeType = opts.changeType ?? "update";
  d.version += 1;
  d.updated_at = iso(ctx.now);
  writeVersion(ctx, d, changeType, changes, opts.summary ?? summarise(changes));
  audit(ctx, `dataset.${changeType}`, "dataset", d.id, {
    version: d.version,
    fields: [...new Set(changes.map((c) => c.field))].sort(),
  });
  datasetChanged(ctx);
  return changes;
}

const listDatasets: Handler = (ctx) => {
  const { state, query } = ctx;
  const q = query.get("q")?.toLowerCase();
  const domains = query.getAll("domain");
  const owners = query.getAll("owner");
  const certified = query.get("certified");
  const quality = query.getAll("quality");
  const sort = query.get("sort") ?? "title";
  let rows = state.datasets.filter((d) => {
    if (q && !d.title.toLowerCase().includes(q) && !d.urn.includes(q)) return false;
    if (domains.length && !domains.includes(d.domain)) return false;
    if (owners.length && !owners.includes(team(state, d.owner_team_id)?.slug ?? "")) return false;
    if (certified !== null && String(d.certified) !== certified) return false;
    if (quality.length && !quality.includes(d.quality_status)) return false;
    return true;
  });
  rows = [...rows].sort((a, b) => {
    if (sort === "-updated_at") return Date.parse(b.updated_at) - Date.parse(a.updated_at);
    if (sort === "-row_count") return (b.row_count ?? -1) - (a.row_count ?? -1);
    return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
  });
  const p = page(rows, ctx);
  return { ...p, items: p.items.map((d) => summary(state, d)) };
};

const createDatasetHandler: Handler = (ctx) => {
  requireRole(ctx, "steward");
  const data = validateCreate(body(ctx));
  if (ctx.user.role === "steward" && data.owner_team_id !== ctx.user.team_id)
    throw forbidden("Stewards can only register datasets for their own team");
  const d = createDataset(ctx, data);
  ctx.changed = true;
  return [201, datasetOut(ctx.state, d, ctx.user)];
};

const getDatasetHandler: Handler = (ctx) => datasetOut(ctx.state, getDataset(ctx.state, ctx.params[0]), ctx.user);

const patchDataset: Handler = (ctx) => {
  const d = getDataset(ctx.state, ctx.params[0]);
  ensureCanManage(ctx.user, d);
  const raw = body(ctx);
  if (typeof raw.expected_version !== "number") throw invalid("expected_version: Field required");
  const fields: Fields = {};
  if (raw.title != null) {
    const t = String(raw.title).trim();
    if (!t) throw invalid("title: String should have at least 1 character");
    fields.title = String(raw.title);
  }
  if (raw.description != null) fields.description = String(raw.description);
  if (raw.domain != null) fields.domain = String(raw.domain).trim().toLowerCase();
  if (raw.tags != null) fields.tags = normaliseTags(raw.tags);
  if (raw.dataset_type != null) {
    if (!TYPES.includes(String(raw.dataset_type))) throw invalid("dataset_type: invalid value");
    fields.dataset_type = raw.dataset_type as FxDataset["dataset_type"];
  }
  if (raw.update_frequency != null) {
    if (!FREQUENCIES.includes(String(raw.update_frequency))) throw invalid("update_frequency: invalid value");
    fields.update_frequency = raw.update_frequency as FxDataset["update_frequency"];
  }
  if (raw.owner_team_id != null) {
    if (!isAdmin(ctx.user)) throw forbidden("Only admins can transfer dataset ownership");
    if (!team(ctx.state, String(raw.owner_team_id))) throw notFound("Owner team not found");
    fields.owner_team_id = String(raw.owner_team_id);
  }
  updateDataset(ctx, d, fields, {
    columns: raw.columns != null ? columnsIn(raw.columns) : null,
    expectedVersion: raw.expected_version,
  });
  ctx.changed = true;
  return datasetOut(ctx.state, d, ctx.user);
};

const deleteDataset: Handler = (ctx) => {
  requireRole(ctx, "admin");
  const d = getDataset(ctx.state, ctx.params[0]);
  const s = ctx.state;
  audit(ctx, "dataset.delete", "dataset", d.id, { urn: d.urn });
  s.datasets = s.datasets.filter((x) => x.id !== d.id);
  s.versions = s.versions.filter((v) => v.dataset_id !== d.id);
  s.edges = s.edges.filter((e) => e.upstream_id !== d.id && e.downstream_id !== d.id);
  s.checks = s.checks.filter((c) => c.dataset_id !== d.id);
  s.access_requests = s.access_requests.filter((r) => r.dataset_id !== d.id);
  datasetChanged(ctx);
  ctx.changed = true;
  return [204, null];
};

const certify: Handler = (ctx) => {
  const d = getDataset(ctx.state, ctx.params[0]);
  ensureCanManage(ctx.user, d);
  const raw = body<{ certified?: boolean; note?: string | null }>(ctx);
  const certified = !!raw.certified;
  const changes = updateDataset(
    ctx,
    d,
    {
      certified,
      certified_at: certified ? iso(ctx.now) : null,
      certified_by_id: certified ? ctx.user.id : null,
    },
    { changeType: certified ? "certify" : "decertify", summary: certified ? "Certified" : "Certification removed" },
  );
  if (changes.length && raw.note) audit(ctx, "dataset.certification_note", "dataset", d.id, { note: raw.note });
  ctx.changed = true;
  return datasetOut(ctx.state, d, ctx.user);
};

const history: Handler = (ctx) => {
  getDataset(ctx.state, ctx.params[0]);
  const rows = ctx.state.versions.filter((v) => v.dataset_id === ctx.params[0]).sort((a, b) => b.version - a.version);
  const p = page(rows, ctx);
  return {
    ...p,
    items: p.items.map((v) => ({
      id: v.id,
      version: v.version,
      change_type: v.change_type,
      summary: v.summary,
      changes: v.changes,
      changed_by: userRef(ctx.state, v.changed_by_id),
      changed_at: v.changed_at,
    })),
  };
};

function metricRows(datasetId: string, days: number) {
  const m = metricsFor(datasetId);
  if (!m) return [];
  const since = todayDay() - days;
  const start = dayOf(m.start);
  const out: { observed_on: string; row_count: number; freshness_lag_hours: number }[] = [];
  m.rows.forEach((rows, i) => {
    if (start + i >= since)
      out.push({ observed_on: isoDate(start + i), row_count: rows, freshness_lag_hours: m.lag[i] });
  });
  return out;
}

const metricsHandler: Handler = (ctx) => metricRows(ctx.params[0], intParam(ctx, "days", 30, 1, 365));

function domains(state: DemoState) {
  const by = new Map<string, { domain: string; datasets: number; certified: number }>();
  for (const d of state.datasets) {
    const e = by.get(d.domain) ?? { domain: d.domain, datasets: 0, certified: 0 };
    e.datasets += 1;
    if (d.certified) e.certified += 1;
    by.set(d.domain, e);
  }
  return [...by.values()].sort((a, b) => b.datasets - a.datasets || a.domain.localeCompare(b.domain));
}

const tags: Handler = (ctx) => {
  const counts = new Map<string, number>();
  for (const d of ctx.state.datasets) for (const t of d.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, intParam(ctx, "limit", 50));
};

function isStale(d: FxDataset, now: number) {
  const sla = slaHours(d.update_frequency);
  return sla !== null && !!d.last_refreshed_at && Date.parse(d.last_refreshed_at) < now - sla * 3_600_000;
}

const overview: Handler = (ctx) => {
  const { state, user } = ctx;
  const pending = state.access_requests.filter((r) => {
    if (r.status !== "pending") return false;
    if (user.role === "steward")
      return state.datasets.find((d) => d.id === r.dataset_id)?.owner_team_id === user.team_id;
    if (user.role === "viewer") return r.requester_id === user.id;
    return true;
  }).length;
  return {
    datasets: state.datasets.length,
    certified: state.datasets.filter((d) => d.certified).length,
    with_pii: state.datasets.filter((d) => d.columns.some((c) => c.is_pii)).length,
    stale: state.datasets.filter((d) => isStale(d, ctx.now)).length,
    failing_quality: state.datasets.filter((d) => d.quality_status === "failing").length,
    domains: domains(state),
    recently_updated: [...state.datasets]
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .slice(0, 8)
      .map((d) => summary(state, d)),
    pending_access_requests: pending,
    lineage_edges: state.edges.length,
  };
};

// --------------------------------------------------------------------------- search & lineage

const FACET_KEYS = Object.keys(FACETS);

const searchHandler: Handler = (ctx) => {
  const q = ctx.query.get("q") ?? "";
  if (q.length > 200) throw invalid("q: String should have at most 200 characters");
  const filters: Record<string, string[]> = {};
  for (const f of FACET_KEYS) filters[f] = ctx.query.getAll(f);
  const sort = ctx.query.get("sort") ?? "relevance";
  if (!["relevance", "name", "updated", "rows", "popularity"].includes(sort)) throw invalid("sort: invalid value");
  return search(ctx.state, {
    q,
    filters,
    sort,
    page: intParam(ctx, "page", 1, 1, 500),
    size: intParam(ctx, "size", 20, 1, 50),
  });
};

const suggestHandler: Handler = (ctx) =>
  suggest(ctx.state, (ctx.query.get("q") ?? "").slice(0, 100), intParam(ctx, "size", 8, 1, 15));

const lineage: Handler = (ctx) => {
  getDataset(ctx.state, ctx.params[0]);
  return lineageGraph(
    ctx.state,
    ctx.params[0],
    intParam(ctx, "upstream_depth", 2, 0, MAX_DEPTH),
    intParam(ctx, "downstream_depth", 2, 0, MAX_DEPTH),
  );
};

const impact: Handler = (ctx) => {
  getDataset(ctx.state, ctx.params[0]);
  return impactAnalysis(ctx.state, ctx.params[0], ctx.query.get("column") || null);
};

function addEdge(
  ctx: Ctx,
  upstream: string,
  downstream: string,
  transformation: string,
  mappings: { source_column: string; target_column: string; transform: string }[] = [],
) {
  if (upstream === downstream) throw conflict("A dataset cannot be its own upstream");
  if (ctx.state.edges.some((e) => e.upstream_id === upstream && e.downstream_id === downstream))
    throw conflict("This lineage edge already exists");
  if (wouldCreateCycle(ctx.state, upstream, downstream))
    throw conflict("Adding this edge would create a cycle in the lineage graph");
  const edge = {
    id: uuid(),
    upstream_id: upstream,
    downstream_id: downstream,
    transformation,
    column_mappings: mappings,
  };
  ctx.state.edges.push(edge);
  datasetChanged(ctx);
  return edge;
}

const createEdge: Handler = (ctx) => {
  const raw = body<{ upstream_id: string; downstream_id: string; transformation?: string; column_mappings?: [] }>(ctx);
  const downstream = getDataset(ctx.state, raw.downstream_id);
  getDataset(ctx.state, raw.upstream_id);
  ensureCanManage(ctx.user, downstream);
  const edge = addEdge(ctx, raw.upstream_id, raw.downstream_id, raw.transformation ?? "", raw.column_mappings ?? []);
  audit(ctx, "lineage.create", "lineage_edge", edge.id, { upstream: raw.upstream_id, downstream: raw.downstream_id });
  ctx.changed = true;
  return [
    201,
    {
      id: edge.id,
      source: edge.upstream_id,
      target: edge.downstream_id,
      transformation: edge.transformation,
      column_mappings: edge.column_mappings,
    },
  ];
};

const deleteEdge: Handler = (ctx) => {
  const edge = ctx.state.edges.find((e) => e.id === ctx.params[0]);
  if (!edge) throw notFound("Edge not found");
  ensureCanManage(ctx.user, getDataset(ctx.state, edge.downstream_id));
  audit(ctx, "lineage.delete", "lineage_edge", edge.id, { upstream: edge.upstream_id, downstream: edge.downstream_id });
  ctx.state.edges = ctx.state.edges.filter((e) => e.id !== edge.id);
  datasetChanged(ctx);
  ctx.changed = true;
  return [204, null];
};

// --------------------------------------------------------------------------- access requests

function accessOut(ctx: Ctx, r: FxAccessRequest) {
  const d = ctx.state.datasets.find((x) => x.id === r.dataset_id);
  return {
    id: r.id,
    dataset: d ? { id: d.id, urn: d.urn, title: d.title } : { id: r.dataset_id, urn: "", title: "Deleted dataset" },
    requester: userRef(ctx.state, r.requester_id),
    access_level: r.access_level,
    justification: r.justification,
    status: r.status,
    decided_by: userRef(ctx.state, r.decided_by_id),
    decided_at: r.decided_at,
    decision_note: r.decision_note,
    expires_at: r.expires_at,
    created_at: r.created_at,
    can_decide: r.status === "pending" && r.requester_id !== ctx.user.id && !!d && canManage(ctx.user, d),
  };
}

const requestAccess: Handler = (ctx) => {
  const d = getDataset(ctx.state, ctx.params[0]);
  const raw = body<{ access_level?: string; justification?: string }>(ctx);
  const level = raw.access_level === "write" ? "write" : "read";
  const justification = String(raw.justification ?? "");
  if (justification.length < 10) throw invalid("justification: String should have at least 10 characters");
  const existing = ctx.state.access_requests.find(
    (r) =>
      r.dataset_id === d.id &&
      r.requester_id === ctx.user.id &&
      r.access_level === level &&
      (r.status === "pending" || (r.status === "approved" && (!r.expires_at || Date.parse(r.expires_at) > ctx.now))),
  );
  if (existing) {
    throw conflict(
      existing.status === "pending"
        ? "You already have a pending request or active grant for this dataset"
        : "You already have active access to this dataset",
      { request_id: existing.id },
    );
  }
  const req: FxAccessRequest = {
    id: uuid(),
    dataset_id: d.id,
    requester_id: ctx.user.id,
    access_level: level,
    justification,
    status: "pending",
    decided_by_id: null,
    decided_at: null,
    decision_note: null,
    expires_at: null,
    created_at: iso(ctx.now),
  };
  ctx.state.access_requests.push(req);
  audit(ctx, "access.request", "access_request", req.id, { dataset: d.urn, level });
  for (const u of ctx.state.users) {
    if (u.team_id === d.owner_team_id && u.role === "steward" && u.is_active) {
      notify(
        ctx,
        u.id,
        "access_request",
        `${ctx.user.full_name} requested ${level} access`,
        `${d.title}: ${justification.slice(0, 140)}`,
        "/access-requests?scope=inbox",
      );
    }
  }
  ctx.changed = true;
  return [201, accessOut(ctx, req)];
};

const listAccess: Handler = (ctx) => {
  const scope = ctx.query.get("scope") ?? "mine";
  const status = ctx.query.get("status");
  let rows = ctx.state.access_requests;
  if (scope === "mine") rows = rows.filter((r) => r.requester_id === ctx.user.id);
  else if (ctx.user.role === "steward") {
    rows = rows.filter(
      (r) => ctx.state.datasets.find((d) => d.id === r.dataset_id)?.owner_team_id === ctx.user.team_id,
    );
  } else if (ctx.user.role !== "admin") throw forbidden("Only stewards and admins have an approvals inbox");
  if (status) rows = rows.filter((r) => r.status === status);
  rows = [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const p = page(rows, ctx);
  return { ...p, items: p.items.map((r) => accessOut(ctx, r)) };
};

function getRequest(ctx: Ctx) {
  const r = ctx.state.access_requests.find((x) => x.id === ctx.params[0]);
  if (!r) throw notFound("Access request not found");
  return r;
}

const decide: Handler = (ctx) => {
  const r = getRequest(ctx);
  if (r.status !== "pending") throw conflict(`Request is already ${r.status}`);
  const d = getDataset(ctx.state, r.dataset_id);
  ensureCanManage(ctx.user, d);
  if (r.requester_id === ctx.user.id) throw forbidden("You cannot decide on your own access request");
  const raw = body<{ approve?: boolean; note?: string | null; expires_in_days?: number | null }>(ctx);
  const approve = !!raw.approve;
  const note = raw.note ?? null;
  const days = raw.expires_in_days === undefined ? 90 : raw.expires_in_days;
  r.status = approve ? "approved" : "denied";
  r.decided_by_id = ctx.user.id;
  r.decided_at = iso(ctx.now);
  r.decision_note = note;
  if (approve && days) r.expires_at = iso(ctx.now + days * 86_400_000);
  audit(ctx, approve ? "access.approve" : "access.deny", "access_request", r.id, {
    dataset: d.urn,
    requester: userById(ctx.state, r.requester_id)?.email,
    note,
  });
  notify(
    ctx,
    r.requester_id,
    "access_decision",
    `Access ${approve ? "approved" : "denied"}: ${d.title}`,
    note ?? "",
    `/datasets/${d.id}`,
  );
  ctx.changed = true;
  return accessOut(ctx, r);
};

const cancelRequest: Handler = (ctx) => {
  const r = getRequest(ctx);
  if (r.requester_id !== ctx.user.id) throw forbidden("Only the requester can cancel a request");
  if (r.status !== "pending") throw conflict(`Request is already ${r.status}`);
  r.status = "cancelled";
  audit(ctx, "access.cancel", "access_request", r.id);
  ctx.changed = true;
  return accessOut(ctx, r);
};

const grants: Handler = (ctx) => {
  getDataset(ctx.state, ctx.params[0]);
  return ctx.state.access_requests
    .filter(
      (r) =>
        r.dataset_id === ctx.params[0] &&
        r.status === "approved" &&
        (!r.expires_at || Date.parse(r.expires_at) > ctx.now),
    )
    .sort((a, b) => Date.parse(b.decided_at ?? "") - Date.parse(a.decided_at ?? ""))
    .map((r) => accessOut(ctx, r));
};

// --------------------------------------------------------------------------- quality

function checkOut(c: FxCheck, limit = 30) {
  return {
    id: c.id,
    name: c.name,
    check_type: c.check_type,
    column_name: c.column_name,
    threshold: c.threshold,
    severity: c.severity,
    enabled: c.enabled,
    last_status: c.last_status,
    last_run_at: c.last_run_at,
    history: c.runs.slice(-limit).map(([ranAt, status, observed, message], i) => ({
      id: i + 1,
      status,
      observed_value: observed,
      message,
      ran_at: ranAt,
    })),
  };
}

function checksFor(state: DemoState, datasetId: string) {
  return state.checks
    .filter((c) => c.dataset_id === datasetId)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

const listChecks: Handler = (ctx) => {
  getDataset(ctx.state, ctx.params[0]);
  return checksFor(ctx.state, ctx.params[0]).map((c) => checkOut(c));
};

const CHECK_TYPES = ["freshness", "row_count_min", "row_count_change", "null_rate", "schema_drift"];

const createCheck: Handler = (ctx) => {
  const d = getDataset(ctx.state, ctx.params[0]);
  ensureCanManage(ctx.user, d);
  const raw = body<Partial<FxCheck>>(ctx);
  const name = String(raw.name ?? "").trim();
  if (!name) throw invalid("name: String should have at least 1 character");
  if (!CHECK_TYPES.includes(String(raw.check_type))) throw invalid("check_type: invalid value");
  if (raw.check_type === "null_rate" && !raw.column_name)
    throw invalid("Value error, Null-rate checks require column_name");
  if (raw.column_name && !d.columns.some((c) => c.name === raw.column_name))
    throw invalid(`Unknown column '${raw.column_name}'`);
  if (raw.threshold != null && raw.threshold < 0)
    throw invalid("threshold: Input should be greater than or equal to 0");
  const check: FxCheck = {
    id: uuid(),
    dataset_id: d.id,
    name,
    check_type: raw.check_type as FxCheck["check_type"],
    column_name: raw.column_name ?? null,
    threshold: raw.threshold ?? null,
    severity: raw.severity === "critical" ? "critical" : "warning",
    enabled: raw.enabled ?? true,
    last_status: null,
    last_run_at: null,
    created_at: iso(ctx.now),
    runs: [],
  };
  ctx.state.checks.push(check);
  audit(ctx, "quality.create_check", "quality_check", check.id, { dataset: d.urn });
  ctx.changed = true;
  return [201, checkOut(check)];
};

function getCheck(ctx: Ctx) {
  const c = ctx.state.checks.find((x) => x.id === ctx.params[0]);
  if (!c) throw notFound("Check not found");
  ensureCanManage(ctx.user, getDataset(ctx.state, c.dataset_id));
  return c;
}

const patchCheck: Handler = (ctx) => {
  const c = getCheck(ctx);
  const raw = body<Partial<FxCheck>>(ctx);
  const applied: Json = {};
  for (const k of ["name", "threshold", "severity", "enabled"] as const) {
    if (k in raw) {
      (c as unknown as Json)[k] = raw[k];
      applied[k] = raw[k];
    }
  }
  audit(ctx, "quality.update_check", "quality_check", c.id, applied);
  ctx.changed = true;
  return checkOut(c);
};

const deleteCheck: Handler = (ctx) => {
  const c = getCheck(ctx);
  audit(ctx, "quality.delete_check", "quality_check", c.id);
  ctx.state.checks = ctx.state.checks.filter((x) => x.id !== c.id);
  ctx.changed = true;
  return [204, null];
};

function runChecksFor(ctx: Ctx, d: FxDataset) {
  const checks = ctx.state.checks.filter((c) => c.dataset_id === d.id && c.enabled);
  if (!checks.length) return;
  const metrics = latestMetrics(metricsFor(d.id), 2);
  const versions = ctx.state.versions.filter(
    (v) => v.dataset_id === d.id && Date.parse(v.changed_at) >= ctx.now - 86_400_000 && v.change_type !== "create",
  );
  const ranAt = iso(ctx.now);
  const statuses: FxCheck["last_status"][] = [];
  const newlyFailing: FxCheck[] = [];
  for (const check of checks) {
    const outcome = evaluate(check, d, metrics, versions, ctx.now);
    if (outcome.status === "fail" && check.last_status !== "fail") newlyFailing.push(check);
    check.last_status = outcome.status;
    check.last_run_at = ranAt;
    check.runs.push([ranAt, outcome.status, outcome.observed, outcome.message]);
    statuses.push(outcome.status);
  }
  const next = rollup(statuses.filter((s): s is NonNullable<typeof s> => !!s));
  if (next !== d.quality_status) {
    d.quality_status = next;
    datasetChanged(ctx);
  }
  if (newlyFailing.length) {
    const names = newlyFailing.map((c) => c.name).join(", ");
    for (const u of ctx.state.users) {
      if (u.team_id === d.owner_team_id && u.role === "steward" && u.is_active) {
        notify(
          ctx,
          u.id,
          "quality_failure",
          `Quality check failing on ${d.title}`,
          `Newly failing: ${names}`,
          `/datasets/${d.id}?tab=quality`,
        );
      }
    }
  }
}

const runChecks: Handler = (ctx) => {
  const d = getDataset(ctx.state, ctx.params[0]);
  ensureCanManage(ctx.user, d);
  runChecksFor(ctx, d);
  ctx.changed = true;
  return checksFor(ctx.state, d.id).map((c) => checkOut(c));
};

const qualityOverview: Handler = (ctx) => {
  const { state } = ctx;
  const byStatus = { healthy: 0, warning: 0, failing: 0, unknown: 0 };
  for (const d of state.datasets) byStatus[d.quality_status] += 1;
  const datasets = new Map(state.datasets.map((d) => [d.id, d]));
  const attention = state.checks
    .filter((c) => c.last_status === "fail" || c.last_status === "warn")
    .sort(
      (a, b) =>
        (a.last_status! < b.last_status! ? -1 : a.last_status! > b.last_status! ? 1 : 0) ||
        Date.parse(b.last_run_at ?? "") - Date.parse(a.last_run_at ?? ""),
    )
    .slice(0, intParam(ctx, "limit", 20, 1, 100))
    .map((c) => {
      const d = datasets.get(c.dataset_id);
      return {
        check_id: c.id,
        dataset_id: c.dataset_id,
        dataset_title: d?.title ?? "",
        dataset_urn: d?.urn ?? "",
        name: c.name,
        check_type: c.check_type,
        status: c.last_status,
        severity: c.severity,
        last_run_at: c.last_run_at,
      };
    });
  const since = ctx.now - 30 * 86_400_000;
  const daily = new Map<string, { date: string; pass: number; warn: number; fail: number; error: number }>();
  for (const c of state.checks) {
    for (const [ranAt, status] of c.runs) {
      if (Date.parse(ranAt) < since) continue;
      const key = ranAt.slice(0, 10);
      const entry = daily.get(key) ?? { date: key, pass: 0, warn: 0, fail: 0, error: 0 };
      entry[status] += 1;
      daily.set(key, entry);
    }
  }
  return {
    datasets_by_status: byStatus,
    checks_total: state.checks.length,
    daily_runs: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    attention,
  };
};

// --------------------------------------------------------------------------- dashboards

function visibleDashboard(ctx: Ctx): FxDashboard {
  const dash = ctx.state.dashboards.find((d) => d.id === ctx.params[0]);
  if (!dash || (dash.owner_id !== ctx.user.id && !dash.is_shared && !isAdmin(ctx.user)))
    throw notFound("Dashboard not found");
  return dash;
}

function ensureOwner(ctx: Ctx, dash: FxDashboard) {
  if (dash.owner_id !== ctx.user.id && !isAdmin(ctx.user)) throw forbidden("Only the owner can change this dashboard");
}

function dashSummary(ctx: Ctx, dash: FxDashboard) {
  return {
    id: dash.id,
    name: dash.name,
    description: dash.description,
    is_shared: dash.is_shared,
    owner: userRef(ctx.state, dash.owner_id),
    tile_count: dash.tiles.length,
    updated_at: dash.updated_at,
    is_owner: dash.owner_id === ctx.user.id,
  };
}

function reconcile(layout: { lg?: LayoutItem[] } | undefined, dash: FxDashboard): { lg: LayoutItem[] } {
  const ids = new Set(dash.tiles.map((t) => t.id));
  const items = (layout?.lg ?? []).filter((it) => ids.has(it.i)).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
  const placed = new Set(items.map((it) => it.i));
  let bottom = Math.max(0, ...items.map((it) => it.y + it.h));
  for (const t of dash.tiles) {
    if (!placed.has(t.id)) {
      items.push({ i: t.id, x: 0, y: bottom, w: 6, h: 4 });
      bottom += 4;
    }
  }
  return { lg: items };
}

function dashOut(ctx: Ctx, dash: FxDashboard) {
  const personal = ctx.state.personal_layouts.find((p) => p.dashboard_id === dash.id && p.user_id === ctx.user.id);
  return {
    ...dashSummary(ctx, dash),
    tiles: dash.tiles.map((t) => ({ ...t })),
    layout: reconcile(personal ? personal.layout : dash.layout, dash),
    has_personal_layout: !!personal,
    can_edit: dash.owner_id === ctx.user.id || isAdmin(ctx.user),
  };
}

const listDashboards: Handler = (ctx) =>
  ctx.state.dashboards
    .filter((d) => d.owner_id === ctx.user.id || d.is_shared)
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .map((d) => dashSummary(ctx, d));

function dashFields(raw: Json, partial: boolean) {
  const out: Partial<Pick<FxDashboard, "name" | "description" | "is_shared">> = {};
  if (raw.name !== undefined || !partial) {
    const name = String(raw.name ?? "").trim();
    if (!name) throw invalid("name: String should have at least 1 character");
    out.name = String(raw.name);
  }
  if (raw.description !== undefined) out.description = String(raw.description ?? "");
  if (raw.is_shared !== undefined) out.is_shared = !!raw.is_shared;
  return out;
}

const createDashboard: Handler = (ctx) => {
  const fields = dashFields(body(ctx), false);
  const dash: FxDashboard = {
    id: newId(ctx, "dashboards"),
    owner_id: ctx.user.id,
    name: fields.name!,
    description: fields.description ?? "",
    is_shared: fields.is_shared ?? false,
    layout: { lg: [] },
    updated_at: iso(ctx.now),
    tiles: [],
  };
  ctx.state.dashboards.push(dash);
  ctx.changed = true;
  return [201, dashOut(ctx, dash)];
};

const getDashboard: Handler = (ctx) => dashOut(ctx, visibleDashboard(ctx));

const patchDashboard: Handler = (ctx) => {
  const dash = visibleDashboard(ctx);
  ensureOwner(ctx, dash);
  Object.assign(dash, dashFields(body(ctx), true));
  dash.updated_at = iso(ctx.now);
  ctx.changed = true;
  return dashOut(ctx, dash);
};

const deleteDashboard: Handler = (ctx) => {
  const dash = visibleDashboard(ctx);
  ensureOwner(ctx, dash);
  ctx.state.dashboards = ctx.state.dashboards.filter((d) => d.id !== dash.id);
  ctx.state.personal_layouts = ctx.state.personal_layouts.filter((p) => p.dashboard_id !== dash.id);
  ctx.changed = true;
  return [204, null];
};

const saveLayout: Handler = (ctx) => {
  const dash = visibleDashboard(ctx);
  const clean = reconcile(body<{ lg?: LayoutItem[] }>(ctx), dash);
  if (dash.owner_id === ctx.user.id) {
    dash.layout = clean;
    dash.updated_at = iso(ctx.now);
  } else {
    const personal = ctx.state.personal_layouts.find((p) => p.dashboard_id === dash.id && p.user_id === ctx.user.id);
    if (personal) {
      personal.layout = clean;
      personal.updated_at = iso(ctx.now);
    } else {
      ctx.state.personal_layouts.push({
        dashboard_id: dash.id,
        user_id: ctx.user.id,
        layout: clean,
        updated_at: iso(ctx.now),
      });
    }
  }
  ctx.changed = true;
  return dashOut(ctx, dash);
};

const resetLayout: Handler = (ctx) => {
  const dash = visibleDashboard(ctx);
  ctx.state.personal_layouts = ctx.state.personal_layouts.filter(
    (p) => !(p.dashboard_id === dash.id && p.user_id === ctx.user.id),
  );
  ctx.changed = true;
  return dashOut(ctx, dash);
};

const STATS = ["datasets", "certified", "with_pii", "stale", "failing_quality", "lineage_edges", "row_count"];

function tileConfig(raw: unknown): TileConfig {
  const c = (raw ?? {}) as Json;
  switch (c.kind) {
    case "chart": {
      const ids = Array.isArray(c.dataset_ids) ? c.dataset_ids.map(String) : [];
      if (ids.length < 1 || ids.length > 5) throw invalid("config.chart.dataset_ids: pick between 1 and 5 datasets");
      const days = c.days === undefined ? 30 : Number(c.days);
      if (!Number.isInteger(days) || days < 7 || days > 180)
        throw invalid("config.chart.days: must be between 7 and 180");
      const metric = c.metric === "freshness_lag_hours" ? "freshness_lag_hours" : "row_count";
      const chart = c.chart === "area" || c.chart === "bar" ? c.chart : "line";
      return { kind: "chart", dataset_ids: ids, metric, days, chart };
    }
    case "stat": {
      if (!STATS.includes(String(c.stat))) throw invalid("config.stat.stat: invalid value");
      return {
        kind: "stat",
        stat: c.stat as Extract<TileConfig, { kind: "stat" }>["stat"],
        dataset_id: (c.dataset_id as string | null | undefined) ?? null,
      };
    }
    case "link": {
      let url: URL;
      try {
        url = new URL(String(c.url ?? ""));
      } catch {
        throw invalid("config.link.url: Input should be a valid URL");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:")
        throw invalid("config.link.url: URL scheme should be 'http' or 'https'");
      return { kind: "link", url: url.toString(), description: String(c.description ?? "").slice(0, 300) };
    }
    case "markdown":
      return { kind: "markdown", body: String(c.body ?? "").slice(0, 5000) };
    default:
      throw invalid("config: Input tag does not match any of the expected tags: 'chart', 'stat', 'link', 'markdown'");
  }
}

const addTile: Handler = (ctx) => {
  const dash = visibleDashboard(ctx);
  ensureOwner(ctx, dash);
  const raw = body<{ title?: string; config?: unknown; w?: number; h?: number }>(ctx);
  const title = String(raw.title ?? "").trim();
  if (!title) throw invalid("title: String should have at least 1 character");
  const config = tileConfig(raw.config);
  const tile = { id: uuid(), tile_type: config.kind, title: String(raw.title), config };
  dash.tiles.push(tile);
  const bottom = Math.max(0, ...dash.layout.lg.map((it) => it.y + it.h));
  dash.layout.lg.push({ i: tile.id, x: 0, y: bottom, w: raw.w ?? 6, h: raw.h ?? 4 });
  dash.updated_at = iso(ctx.now);
  ctx.changed = true;
  return [201, dashOut(ctx, dash)];
};

function getTile(ctx: Ctx, dash: FxDashboard) {
  const tile = dash.tiles.find((t) => t.id === ctx.params[1]);
  if (!tile) throw notFound("Tile not found");
  return tile;
}

const patchTile: Handler = (ctx) => {
  const dash = visibleDashboard(ctx);
  ensureOwner(ctx, dash);
  const tile = getTile(ctx, dash);
  const raw = body<{ title?: string | null; config?: unknown }>(ctx);
  if (raw.title != null) tile.title = String(raw.title);
  if (raw.config != null) {
    tile.config = tileConfig(raw.config);
    tile.tile_type = tile.config.kind;
  }
  dash.updated_at = iso(ctx.now);
  ctx.changed = true;
  return dashOut(ctx, dash);
};

const deleteTile: Handler = (ctx) => {
  const dash = visibleDashboard(ctx);
  ensureOwner(ctx, dash);
  const tile = getTile(ctx, dash);
  dash.tiles = dash.tiles.filter((t) => t.id !== tile.id);
  dash.updated_at = iso(ctx.now);
  ctx.changed = true;
  return dashOut(ctx, dash);
};

const series: Handler = (ctx) => {
  const ids = ctx.query.getAll("dataset_id");
  if (ids.length < 1 || ids.length > 5) throw invalid("dataset_id: pick between 1 and 5 datasets");
  const metric = ctx.query.get("metric") === "freshness_lag_hours" ? "freshness_lag_hours" : "row_count";
  const days = intParam(ctx, "days", 30, 1, 365);
  return ids.flatMap((id) => {
    const d = ctx.state.datasets.find((x) => x.id === id);
    if (!d) return [];
    return [
      {
        dataset_id: d.id,
        title: d.title,
        urn: d.urn,
        points: metricRows(d.id, days).map((p) => ({ date: p.observed_on, value: p[metric] })),
      },
    ];
  });
};

// --------------------------------------------------------------------------- saved searches & notifications

function searchLink(s: FxSavedSearch) {
  const sp = new URLSearchParams();
  if (s.query) sp.append("q", s.query);
  for (const key of Object.keys(s.filters).sort()) for (const v of s.filters[key]) sp.append(key, v);
  const qs = sp.toString();
  return `/search${qs ? `?${qs}` : ""}`;
}

function savedOut(s: FxSavedSearch) {
  return {
    id: s.id,
    name: s.name,
    query: s.query,
    filters: s.filters,
    alert_enabled: s.alert_enabled,
    last_checked_at: s.last_checked_at,
    last_match_count: s.last_match_count,
    created_at: s.created_at,
    link: searchLink(s),
  };
}

const listSaved: Handler = (ctx) =>
  ctx.state.saved_searches
    .filter((s) => s.user_id === ctx.user.id)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .map(savedOut);

const createSaved: Handler = (ctx) => {
  const raw = body<{ name?: string; query?: string; filters?: Record<string, string[]>; alert_enabled?: boolean }>(ctx);
  const name = String(raw.name ?? "").trim();
  if (!name) throw invalid("name: String should have at least 1 character");
  const filters = raw.filters ?? {};
  const unknown = Object.keys(filters).filter((k) => !FACET_KEYS.includes(k));
  if (unknown.length) throw invalid(`filters: Value error, Unknown filters: ${unknown.sort().join(", ")}`);
  const s: FxSavedSearch = {
    id: uuid(),
    user_id: ctx.user.id,
    name: String(raw.name),
    query: String(raw.query ?? ""),
    filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v.length)),
    alert_enabled: !!raw.alert_enabled,
    last_checked_at: iso(ctx.now),
    last_match_count: 0,
    created_at: iso(ctx.now),
  };
  ctx.state.saved_searches.push(s);
  ctx.changed = true;
  return [201, savedOut(s)];
};

function getSaved(ctx: Ctx) {
  const s = ctx.state.saved_searches.find((x) => x.id === ctx.params[0]);
  if (!s || s.user_id !== ctx.user.id) throw notFound("Saved search not found");
  return s;
}

const patchSaved: Handler = (ctx) => {
  const s = getSaved(ctx);
  const raw = body<{ name?: string; alert_enabled?: boolean }>(ctx);
  if (raw.name !== undefined) s.name = String(raw.name);
  if (raw.alert_enabled !== undefined) s.alert_enabled = !!raw.alert_enabled;
  if (raw.alert_enabled) s.last_checked_at = iso(ctx.now);
  ctx.changed = true;
  return savedOut(s);
};

const deleteSaved: Handler = (ctx) => {
  const s = getSaved(ctx);
  ctx.state.saved_searches = ctx.state.saved_searches.filter((x) => x.id !== s.id);
  ctx.changed = true;
  return [204, null];
};

/**
 * Stand-in for the worker's 5-minute alert cron (services/alerts.py): whenever datasets have
 * changed since a saved search was last checked, run it and notify its owner.
 */
function evaluateAlerts(ctx: Ctx) {
  const lastWrite = ctx.state.last_dataset_write;
  if (!lastWrite) return;
  for (const s of ctx.state.saved_searches) {
    if (!s.alert_enabled) continue;
    const since = s.last_checked_at ?? iso(ctx.now - 86_400_000);
    if (Date.parse(lastWrite) < Date.parse(since)) continue;
    const result = search(ctx.state, {
      q: s.query,
      filters: s.filters,
      size: 5,
      page: 1,
      sort: "updated",
      updatedSince: since,
    });
    s.last_checked_at = iso(ctx.now);
    s.last_match_count = result.total;
    ctx.changed = true;
    if (!result.total) continue;
    const titles = result.items
      .slice(0, 3)
      .map((h) => h.title)
      .join(", ");
    const more = result.total - Math.min(3, result.items.length);
    notify(
      ctx,
      s.user_id,
      "saved_search",
      `${result.total} new or updated match${result.total !== 1 ? "es" : ""} for “${s.name}”`,
      titles + (more > 0 ? ` and ${more} more` : ""),
      searchLink(s),
    );
  }
}

const listNotifications: Handler = (ctx) => {
  evaluateAlerts(ctx);
  const unreadOnly = ctx.query.get("unread_only") === "true";
  return ctx.state.notifications
    .filter((n) => n.user_id === ctx.user.id && (!unreadOnly || !n.read_at))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, intParam(ctx, "limit", 30, 1, 100))
    .map(({ user_id: _u, ...n }) => {
      void _u;
      return n;
    });
};

const unreadCount: Handler = (ctx) => {
  evaluateAlerts(ctx);
  return { count: ctx.state.notifications.filter((n) => n.user_id === ctx.user.id && !n.read_at).length };
};

const markRead: Handler = (ctx) => {
  const n = ctx.state.notifications.find((x) => x.id === ctx.params[0]);
  if (!n || n.user_id !== ctx.user.id) throw notFound("Notification not found");
  n.read_at ??= iso(ctx.now);
  ctx.changed = true;
  return [204, null];
};

const markAllRead: Handler = (ctx) => {
  for (const n of ctx.state.notifications) if (n.user_id === ctx.user.id && !n.read_at) n.read_at = iso(ctx.now);
  ctx.changed = true;
  return [204, null];
};

// --------------------------------------------------------------------------- admin

const listTeams: Handler = (ctx) =>
  [...ctx.state.teams]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => ({
      ...t,
      dataset_count: ctx.state.datasets.filter((d) => d.owner_team_id === t.id).length,
      member_count: ctx.state.users.filter((u) => u.team_id === t.id).length,
    }));

const listUsers: Handler = (ctx) => {
  requireRole(ctx, "admin");
  return [...ctx.state.users].sort((a, b) => a.full_name.localeCompare(b.full_name)).map((u) => userOut(ctx.state, u));
};

const patchUser: Handler = (ctx) => {
  requireRole(ctx, "admin");
  const target = userById(ctx.state, ctx.params[0]);
  if (!target) throw notFound("User not found");
  const raw = body<{ role?: Role | null; team_id?: string | null; is_active?: boolean | null }>(ctx);
  if (target.id === ctx.user.id && ("role" in raw || raw.is_active === false))
    throw invalid("You cannot change your own role or deactivate yourself");
  if (raw.team_id && !team(ctx.state, raw.team_id)) throw notFound("Team not found");
  const before: Json = {};
  const after: Json = {};
  for (const k of ["role", "team_id", "is_active"] as const) {
    if (!(k in raw)) continue;
    before[k] = String(target[k] ?? "None");
    after[k] = String(raw[k] ?? "None");
    (target as unknown as Json)[k] = raw[k];
  }
  audit(ctx, "user.update", "user", target.id, { before, after });
  ctx.changed = true;
  return userOut(ctx.state, target);
};

const auditLog: Handler = (ctx) => {
  requireRole(ctx, "steward");
  const action = ctx.query.get("action");
  const entityType = ctx.query.get("entity_type");
  const entityId = ctx.query.get("entity_id");
  const actor = ctx.query.get("actor_id");
  const rows = ctx.state.audit
    .filter(
      (a) =>
        (!action || a.action.startsWith(action)) &&
        (!entityType || a.entity_type === entityType) &&
        (!entityId || a.entity_id === entityId) &&
        (!actor || a.actor_id === actor),
    )
    .sort((a, b) => b.id - a.id);
  const p = page(rows, ctx, 50);
  return {
    ...p,
    items: p.items.map((a) => ({
      id: a.id,
      actor: userRef(ctx.state, a.actor_id),
      action: a.action,
      entity_type: a.entity_type,
      entity_id: a.entity_id,
      details: a.details,
      created_at: a.created_at,
    })),
  };
};

// --------------------------------------------------------------------------- ingestion

const STEP_MS = 450;

function jobOut(ctx: Ctx, j: FxJob) {
  return {
    id: j.id,
    kind: j.kind,
    source_name: j.source_name,
    status: j.status,
    progress: j.progress,
    total: j.total,
    stats: j.stats,
    error: j.error,
    created_by: userRef(ctx.state, j.created_by_id),
    created_at: j.created_at,
    started_at: j.started_at,
    finished_at: j.finished_at,
  };
}

function jobDetail(ctx: Ctx, j: FxJob) {
  return { ...jobOut(ctx, j), log: j.log, params: j.params };
}

function log(j: FxJob, now: number, level: "info" | "warning" | "error", message: string) {
  j.log = [...j.log.slice(-499), { ts: iso(now), level, message }];
}

function emptyStats() {
  return { created: 0, updated: 0, unchanged: 0, failed: 0, edges: 0 };
}

/** Port of services.ingestion.upsert_discovered for one replayed item. */
function upsertDiscovered(ctx: Ctx, j: FxJob, item: FxDiscovered, ownerTeamId: string, extraTags: string[]) {
  const existing = ctx.state.datasets.find((d) => d.urn === item.urn.toLowerCase());
  const nowIso = iso(ctx.now);
  if (!existing) {
    createDataset(
      ctx,
      {
        ...item.payload,
        tags: normaliseTags([...extraTags, ...item.payload.tags]),
        owner_team_id: ownerTeamId,
      },
      { urn: item.urn, rowCount: item.row_count, refreshed: nowIso },
    );
    j.stats.created += 1;
    return;
  }
  const current = new Map(existing.columns.map((c) => [c.name, c]));
  const merged = item.payload.columns.map((col) => {
    const prev = current.get(col.name);
    return {
      ...col,
      description: prev?.description ? prev.description : col.description,
      is_pii: prev ? prev.is_pii : col.is_pii,
      pii_category: prev ? prev.pii_category : col.pii_category,
    };
  });
  const fields: Fields = {};
  if (!existing.description && item.payload.description) fields.description = item.payload.description;
  const changes = updateDataset(ctx, existing, fields, { columns: merged, changeType: "ingestion" });
  if (item.row_count !== null) existing.row_count = item.row_count;
  existing.last_refreshed_at = nowIso;
  j.stats[changes.length ? "updated" : "unchanged"] += 1;
}

function linkUpstreams(ctx: Ctx, j: FxJob, items: FxDiscovered[]) {
  const byUrn = new Map(ctx.state.datasets.map((d) => [d.urn, d.id]));
  for (const item of items) {
    const target = byUrn.get(item.urn.toLowerCase());
    for (const up of item.upstream_urns) {
      const source = byUrn.get(up.toLowerCase());
      if (!source || !target) {
        log(j, ctx.now, "warning", `Unknown upstream '${up}' for ${item.urn}; edge skipped`);
        continue;
      }
      if (ctx.state.edges.some((e) => e.upstream_id === source && e.downstream_id === target)) continue;
      try {
        addEdge(ctx, source, target, `ingestion:${j.kind}`);
      } catch (err) {
        log(j, ctx.now, "warning", `Edge ${up} -> ${item.urn} skipped: ${(err as Error).message}`);
        continue;
      }
      j.stats.edges += 1;
    }
  }
}

/**
 * The worker, replayed lazily: each request moves running jobs forward by the time that has
 * passed, a few items per second, so the UI can poll progress like it does against the API.
 */
function advanceJobs(ctx: Ctx) {
  for (const plan of [...ctx.state.job_plans]) {
    const j = ctx.state.jobs.find((x) => x.id === plan.job_id);
    if (!j) continue;
    const actor = userById(ctx.state, j.created_by_id) ?? ctx.user;
    const jobCtx: Ctx = { ...ctx, user: actor };
    const elapsed = ctx.now - plan.started_ms;
    if (j.status === "queued" && elapsed >= STEP_MS) {
      j.status = "running";
      j.started_at = iso(plan.started_ms + STEP_MS);
      j.error = null;
      log(j, ctx.now, "info", `Job started (${j.kind})`);
      if (j.kind === "postgres") {
        log(j, ctx.now, "info", `Connecting to source '${j.source_name}'`);
        const schemas = [...new Set(plan.items.map((i) => i.payload.domain))].sort();
        log(j, ctx.now, "info", `Discovered ${plan.items.length} tables/views in schemas ${schemas.join(", ")}`);
      } else if (j.kind === "reindex") {
        log(j, ctx.now, "info", "Rebuilding search index");
      }
      j.total = j.kind === "reindex" ? 0 : plan.items.length;
      ctx.changed = true;
    }
    if (j.status !== "running") continue;
    if (j.kind === "reindex") {
      if (elapsed < STEP_MS * 3) continue;
      touch();
      j.total = j.progress = ctx.state.datasets.length;
      j.stats = { indexed: ctx.state.datasets.length };
      log(j, ctx.now, "info", `Indexed ${ctx.state.datasets.length} datasets into a fresh index and swapped the alias`);
    } else {
      const due = Math.min(plan.items.length, Math.floor((elapsed - STEP_MS) / STEP_MS));
      while (plan.applied < due) {
        const item = plan.items[plan.applied];
        try {
          const owner = plan.owner_team_id ?? plan.owner_by_urn[item.urn];
          upsertDiscovered(jobCtx, j, item, owner, (j.params.tags as string[] | undefined) ?? []);
        } catch (err) {
          j.stats.failed += 1;
          log(j, ctx.now, "error", `${item.urn}: ${(err as Error).message}`);
        }
        plan.applied += 1;
        j.progress = plan.applied;
        ctx.changed = true;
      }
      if (plan.applied < plan.items.length) continue;
      linkUpstreams(jobCtx, j, plan.items);
      const s = j.stats;
      log(
        j,
        ctx.now,
        "info",
        `Done: ${s.created} created, ${s.updated} updated, ${s.unchanged} unchanged, ${s.failed} failed, ${s.edges} lineage edges`,
      );
    }
    j.status = "succeeded";
    j.finished_at = iso(ctx.now);
    ctx.state.job_plans = ctx.state.job_plans.filter((p) => p !== plan);
    ctx.changed = true;
  }
}

const listSources: Handler = () => sourceNames().map((name) => ({ name, kind: "postgres" }));

function checkTeam(ctx: Ctx, teamId: string) {
  if (!team(ctx.state, teamId)) throw notFound("Owner team not found");
  if (ctx.user.role === "steward" && ctx.user.team_id !== teamId)
    throw forbidden("Stewards can only ingest datasets for their own team");
}

function newJob(ctx: Ctx, kind: FxJob["kind"], source: string, params: Json, total = 0): FxJob {
  const j: FxJob = {
    id: uuid(),
    kind,
    source_name: source,
    status: "queued",
    progress: 0,
    total,
    stats: kind === "reindex" ? {} : emptyStats(),
    error: null,
    log: [],
    params,
    created_by_id: ctx.user.id,
    created_at: iso(ctx.now),
    started_at: null,
    finished_at: null,
  };
  ctx.state.jobs.push(j);
  return j;
}

const postgresJob: Handler = (ctx) => {
  requireRole(ctx, "steward");
  const raw = body<{ source_name?: string; owner_team_id?: string; schemas?: string[]; tags?: string[] }>(ctx);
  const snap = sourceSnapshot(String(raw.source_name));
  if (!snap) throw invalid(`Unknown source '${raw.source_name}'`);
  checkTeam(ctx, String(raw.owner_team_id));
  const running = ctx.state.jobs.some(
    (j) => j.source_name === raw.source_name && (j.status === "queued" || j.status === "running"),
  );
  if (running) throw conflict("A scan of this source is already queued or running");
  const schemas = raw.schemas ?? [];
  const tags = normaliseTags(raw.tags ?? []);
  const j = newJob(ctx, "postgres", String(raw.source_name), {
    owner_team_id: raw.owner_team_id,
    schemas,
    tags,
  });
  ctx.state.job_plans.push({
    job_id: j.id,
    items: snap.items.filter((i) => !schemas.length || schemas.includes(i.payload.domain)),
    owner_team_id: String(raw.owner_team_id),
    owner_by_urn: {},
    started_ms: ctx.now,
    applied: 0,
  });
  audit(ctx, "ingestion.start", "ingestion_job", j.id, { source: raw.source_name });
  ctx.changed = true;
  return [202, jobDetail(ctx, j)];
};

function parseCsv(content: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (quoted) {
      if (ch === '"' && content[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && content[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [header, ...rest] = rows.filter((r) => r.some((c) => c !== ""));
  if (!header) return [];
  return rest.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

function parseManifest(content: string, format: "json" | "csv"): unknown[] {
  if (format === "csv") return parseCsv(content);
  const data = JSON.parse(content) as unknown;
  const rows = data && typeof data === "object" && !Array.isArray(data) ? ((data as Json).datasets ?? []) : data;
  if (!Array.isArray(rows)) throw new Error("Manifest must be a list or an object with a 'datasets' list");
  return rows;
}

function splitList(value: unknown): string[] {
  if (typeof value === "string")
    return value
      .split(/[;|]/)
      .map((v) => v.trim())
      .filter(Boolean);
  return Array.isArray(value) ? value.map(String) : [];
}

/** Port of services.ingestion.ManifestEntry validation and mapping. */
function manifestItem(raw: unknown, teams: Map<string, string>): { item: FxDiscovered; owner: string } {
  const r = (raw ?? {}) as Json;
  for (const key of ["name", "domain", "owner_team", "source_system"]) {
    if (r[key] === undefined || r[key] === null || r[key] === "") throw new Error(`Field required: ${key}`);
  }
  const owner = teams.get(String(r.owner_team));
  if (!owner) throw new Error(`unknown owner_team '${r.owner_team}'`);
  const frequency = String(r.update_frequency || "daily");
  const type = String(r.dataset_type || "table");
  if (!FREQUENCIES.includes(frequency))
    throw new Error(`Input should be ${FREQUENCIES.map((f) => `'${f}'`).join(", ")}`);
  if (!TYPES.includes(type)) throw new Error(`Input should be ${TYPES.map((f) => `'${f}'`).join(", ")}`);
  let columns: { name: string; type?: string; description?: string; pii?: boolean | null }[] = [];
  if (typeof r.columns === "string") {
    columns = r.columns
      .split(";")
      .filter((p) => p.trim())
      .map((p) => {
        const [name, typ] = p.split(":");
        return { name: name.trim(), type: (typ || "string").trim() };
      });
  } else if (Array.isArray(r.columns)) columns = r.columns as typeof columns;
  const name = String(r.name);
  const schema = r.schema ? `.${r.schema}` : "";
  const rowCount = r.row_count === undefined || r.row_count === null || r.row_count === "" ? null : Number(r.row_count);
  return {
    owner,
    item: {
      urn: `${r.source_system}${schema}.${name}`.toLowerCase(),
      upstream_urns: splitList(r.upstream),
      row_count: rowCount,
      payload: {
        name,
        title: r.title ? String(r.title) : humanise(name),
        description: String(r.description ?? ""),
        domain: String(r.domain).trim().toLowerCase(),
        tags: splitList(r.tags),
        dataset_type: type as FxDataset["dataset_type"],
        source_system: String(r.source_system),
        update_frequency: frequency as FxDataset["update_frequency"],
        columns: columns.map((c) => {
          const detected = detectPii(c.name);
          return {
            name: c.name,
            data_type: c.type ?? "string",
            description: c.description ?? "",
            is_pii: c.pii !== undefined && c.pii !== null ? !!c.pii : detected !== null,
            pii_category: c.pii !== false ? detected : null,
            nullable: true,
            is_primary_key: false,
          };
        }),
      },
    },
  };
}

const manifestJob: Handler = async (ctx) => {
  requireRole(ctx, "steward");
  const form = ctx.body as FormData;
  const file = form?.get?.("file");
  if (!(file instanceof Blob)) throw invalid("file: Field required");
  if (file.size > 2_000_000) throw invalid("Manifest is too large");
  const filename = (file as File).name ?? "manifest-upload";
  const format = filename.toLowerCase().endsWith(".csv") || file.type === "text/csv" ? "csv" : "json";
  const content = (await file.text()).replace(/^\uFEFF/, "");
  let rows: unknown[];
  try {
    rows = parseManifest(content, format);
  } catch (err) {
    throw invalid(`Could not parse manifest: ${(err as Error).message}`);
  }
  if (!rows.length) throw invalid("Manifest contains no datasets");
  if (ctx.user.role === "steward") {
    const mine = team(ctx.state, ctx.user.team_id)?.slug;
    const foreign = [...new Set(rows.map((r) => String((r as Json)?.owner_team)))].filter((s) => s !== mine).sort();
    if (foreign.length)
      throw forbidden(`Stewards can only import datasets for their own team (found: ${foreign.join(", ")})`);
  }
  const source = String(form.get("source_name") || filename || "manifest-upload");
  const j = newJob(ctx, "manifest", source, { format, filename }, rows.length);
  const teams = new Map(ctx.state.teams.map((t) => [t.slug, t.id]));
  const items: FxDiscovered[] = [];
  const owners: Record<string, string> = {};
  log(j, ctx.now, "info", `Manifest contains ${rows.length} entries`);
  rows.forEach((raw, n) => {
    try {
      const { item, owner } = manifestItem(raw, teams);
      items.push(item);
      owners[item.urn] = owner;
    } catch (err) {
      j.stats.failed += 1;
      log(j, ctx.now, "error", `Row ${n + 1}: ${(err as Error).message}`);
    }
  });
  ctx.state.job_plans.push({
    job_id: j.id,
    items,
    owner_team_id: null,
    owner_by_urn: owners,
    started_ms: ctx.now,
    applied: 0,
  });
  audit(ctx, "ingestion.start", "ingestion_job", j.id, { manifest: filename });
  ctx.changed = true;
  return [202, jobDetail(ctx, j)];
};

const listJobs: Handler = (ctx) => {
  advanceJobs(ctx);
  const status = ctx.query.get("status");
  const rows = ctx.state.jobs
    .filter((j) => !status || j.status === status)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const p = page(rows, ctx, 20);
  return { ...p, items: p.items.map((j) => jobOut(ctx, j)) };
};

function findJob(ctx: Ctx) {
  const j = ctx.state.jobs.find((x) => x.id === ctx.params[0]);
  if (!j) throw notFound("Job not found");
  return j;
}

const getJob: Handler = (ctx) => {
  advanceJobs(ctx);
  return jobDetail(ctx, findJob(ctx));
};

const retryJob: Handler = (ctx) => {
  requireRole(ctx, "steward");
  const j = findJob(ctx);
  if (j.status !== "failed" || j.kind === "reindex") throw conflict("Only failed ingestion jobs can be retried");
  j.status = "queued";
  j.progress = 0;
  audit(ctx, "ingestion.retry", "ingestion_job", j.id);
  // The seeded failure is a manifest whose content isn't stored; replaying it fails the same way.
  const plan = ctx.state.job_plans.find((p) => p.job_id === j.id);
  if (!plan) {
    j.status = "failed";
    j.finished_at = iso(ctx.now);
    log(j, ctx.now, "info", "Job started (manifest)");
    log(j, ctx.now, "error", `Job failed: ${j.error ?? "manifest content is no longer available"}`);
  }
  ctx.changed = true;
  return [202, jobDetail(ctx, j)];
};

const reindex: Handler = (ctx) => {
  requireRole(ctx, "admin");
  const j = newJob(ctx, "reindex", "opensearch", {});
  ctx.state.job_plans.push({
    job_id: j.id,
    items: [],
    owner_team_id: null,
    owner_by_urn: {},
    started_ms: ctx.now,
    applied: 0,
  });
  audit(ctx, "search.reindex", "ingestion_job", j.id);
  ctx.changed = true;
  return [202, jobDetail(ctx, j)];
};

const outbox: Handler = (ctx) => {
  requireRole(ctx, "admin");
  return { pending: 0, recent_errors: [] };
};

// --------------------------------------------------------------------------- auth

export function login(ctx: Omit<Ctx, "user"> & { user?: FxUser }) {
  const raw = (ctx.body ?? {}) as { email?: string; password?: string };
  const email = String(raw.email ?? "")
    .trim()
    .toLowerCase();
  const user = ctx.state.users.find((u) => u.email.toLowerCase() === email);
  if (!user || raw.password !== DEMO_PASSWORD) throw unauthorized("Invalid email or password");
  if (!user.is_active) throw unauthorized("Account disabled");
  user.last_login_at = iso(ctx.now);
  audit({ ...ctx, user } as Ctx, "auth.login", "user", user.id);
  return user;
}

const me: Handler = (ctx) => userOut(ctx.state, ctx.user);

// --------------------------------------------------------------------------- routing

const ID = "([^/]+)";
export const ROUTES: [string, RegExp, Handler][] = [
  ["GET", /^\/auth\/me$/, me],
  ["GET", /^\/datasets$/, listDatasets],
  ["POST", /^\/datasets$/, createDatasetHandler],
  ["GET", new RegExp(`^/datasets/${ID}$`), getDatasetHandler],
  ["PATCH", new RegExp(`^/datasets/${ID}$`), patchDataset],
  ["DELETE", new RegExp(`^/datasets/${ID}$`), deleteDataset],
  ["POST", new RegExp(`^/datasets/${ID}/certification$`), certify],
  ["GET", new RegExp(`^/datasets/${ID}/history$`), history],
  ["GET", new RegExp(`^/datasets/${ID}/metrics$`), metricsHandler],
  ["GET", new RegExp(`^/datasets/${ID}/lineage$`), lineage],
  ["GET", new RegExp(`^/datasets/${ID}/impact$`), impact],
  ["GET", new RegExp(`^/datasets/${ID}/quality-checks$`), listChecks],
  ["POST", new RegExp(`^/datasets/${ID}/quality-checks$`), createCheck],
  ["POST", new RegExp(`^/datasets/${ID}/quality-checks/run$`), runChecks],
  ["POST", new RegExp(`^/datasets/${ID}/access-requests$`), requestAccess],
  ["GET", new RegExp(`^/datasets/${ID}/access$`), grants],
  ["GET", /^\/domains$/, (ctx) => domains(ctx.state)],
  ["GET", /^\/tags$/, tags],
  ["GET", /^\/stats\/overview$/, overview],
  ["GET", /^\/search$/, searchHandler],
  ["GET", /^\/search\/suggest$/, suggestHandler],
  ["POST", /^\/lineage\/edges$/, createEdge],
  ["DELETE", new RegExp(`^/lineage/edges/${ID}$`), deleteEdge],
  ["GET", /^\/access-requests$/, listAccess],
  ["POST", new RegExp(`^/access-requests/${ID}/decision$`), decide],
  ["POST", new RegExp(`^/access-requests/${ID}/cancel$`), cancelRequest],
  ["PATCH", new RegExp(`^/quality-checks/${ID}$`), patchCheck],
  ["DELETE", new RegExp(`^/quality-checks/${ID}$`), deleteCheck],
  ["GET", /^\/quality\/overview$/, qualityOverview],
  ["GET", /^\/dashboards$/, listDashboards],
  ["POST", /^\/dashboards$/, createDashboard],
  ["GET", new RegExp(`^/dashboards/${ID}$`), getDashboard],
  ["PATCH", new RegExp(`^/dashboards/${ID}$`), patchDashboard],
  ["DELETE", new RegExp(`^/dashboards/${ID}$`), deleteDashboard],
  ["PUT", new RegExp(`^/dashboards/${ID}/layout$`), saveLayout],
  ["DELETE", new RegExp(`^/dashboards/${ID}/layout$`), resetLayout],
  ["POST", new RegExp(`^/dashboards/${ID}/tiles$`), addTile],
  ["PATCH", new RegExp(`^/dashboards/${ID}/tiles/${ID}$`), patchTile],
  ["DELETE", new RegExp(`^/dashboards/${ID}/tiles/${ID}$`), deleteTile],
  ["GET", /^\/metrics\/series$/, series],
  ["GET", /^\/saved-searches$/, listSaved],
  ["POST", /^\/saved-searches$/, createSaved],
  ["PATCH", new RegExp(`^/saved-searches/${ID}$`), patchSaved],
  ["DELETE", new RegExp(`^/saved-searches/${ID}$`), deleteSaved],
  ["GET", /^\/notifications$/, listNotifications],
  ["GET", /^\/notifications\/unread-count$/, unreadCount],
  ["POST", /^\/notifications\/read-all$/, markAllRead],
  ["POST", new RegExp(`^/notifications/${ID}/read$`), markRead],
  ["GET", /^\/teams$/, listTeams],
  ["GET", /^\/users$/, listUsers],
  ["PATCH", new RegExp(`^/users/${ID}$`), patchUser],
  ["GET", /^\/audit$/, auditLog],
  ["GET", /^\/ingestion\/sources$/, listSources],
  ["POST", /^\/ingestion\/jobs\/postgres$/, postgresJob],
  ["POST", /^\/ingestion\/jobs\/manifest$/, manifestJob],
  ["GET", /^\/ingestion\/jobs$/, listJobs],
  ["GET", new RegExp(`^/ingestion/jobs/${ID}$`), getJob],
  ["POST", new RegExp(`^/ingestion/jobs/${ID}/retry$`), retryJob],
  ["POST", /^\/admin\/reindex$/, reindex],
  ["GET", /^\/admin\/outbox$/, outbox],
];
