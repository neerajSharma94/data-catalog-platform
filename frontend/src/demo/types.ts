// Shape of src/demo/fixture.json, written by backend/app/seed/export_fixture.py.
// Rows mirror the Postgres tables (foreign keys as ids), not the API responses.

import type {
  AccessStatus,
  CheckStatus,
  CheckType,
  DatasetType,
  JobKind,
  JobStatus,
  LayoutItem,
  QualityStatus,
  Role,
  TileConfig,
  UpdateFrequency,
} from "@/lib/types";

export interface FxTeam {
  id: string;
  slug: string;
  name: string;
  description: string;
  slack_channel: string | null;
}

export interface FxUser {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  team_id: string | null;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface FxColumn {
  id: string;
  name: string;
  data_type: string;
  description: string;
  is_pii: boolean;
  pii_category: string | null;
  nullable: boolean;
  is_primary_key: boolean;
  ordinal: number;
}

export interface FxDataset {
  id: string;
  urn: string;
  name: string;
  title: string;
  description: string;
  domain: string;
  owner_team_id: string;
  tags: string[];
  dataset_type: DatasetType;
  source_system: string;
  update_frequency: UpdateFrequency;
  quality_status: QualityStatus;
  certified: boolean;
  certified_at: string | null;
  certified_by_id: string | null;
  row_count: number | null;
  last_refreshed_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  columns: FxColumn[];
}

export interface FxChange {
  field: string;
  old: unknown;
  new: unknown;
}

export interface FxVersion {
  id: string;
  dataset_id: string;
  version: number;
  change_type: string;
  summary: string;
  changes: FxChange[];
  changed_by_id: string | null;
  changed_at: string;
}

export interface FxMapping {
  source_column: string;
  target_column: string;
  transform: string;
}

export interface FxEdge {
  id: string;
  upstream_id: string;
  downstream_id: string;
  transformation: string;
  column_mappings: FxMapping[];
}

export interface FxMetrics {
  start: string;
  rows: number[];
  lag: number[];
  nulls: Record<string, number>;
}

/** [ran_at, status, observed_value, message] */
export type FxRun = [string, CheckStatus, number | null, string];

export interface FxCheck {
  id: string;
  dataset_id: string;
  name: string;
  check_type: CheckType;
  column_name: string | null;
  threshold: number | null;
  severity: "warning" | "critical";
  enabled: boolean;
  last_status: CheckStatus | null;
  last_run_at: string | null;
  created_at: string;
  runs: FxRun[];
}

export interface FxAccessRequest {
  id: string;
  dataset_id: string;
  requester_id: string;
  access_level: "read" | "write";
  justification: string;
  status: AccessStatus;
  decided_by_id: string | null;
  decided_at: string | null;
  decision_note: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface FxTile {
  id: string;
  tile_type: "chart" | "stat" | "link" | "markdown";
  title: string;
  config: TileConfig;
}

export interface FxDashboard {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  is_shared: boolean;
  layout: { lg: LayoutItem[] };
  updated_at: string;
  tiles: FxTile[];
}

export interface FxSavedSearch {
  id: string;
  user_id: string;
  name: string;
  query: string;
  filters: Record<string, string[]>;
  alert_enabled: boolean;
  last_checked_at: string | null;
  last_match_count: number;
  created_at: string;
}

export interface FxNotification {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export interface FxLogEntry {
  ts: string;
  level: "info" | "warning" | "error";
  message: string;
}

export interface FxJob {
  id: string;
  kind: JobKind;
  source_name: string;
  status: JobStatus;
  progress: number;
  total: number;
  stats: Record<string, number>;
  error: string | null;
  log: FxLogEntry[];
  params: Record<string, unknown>;
  created_by_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface FxAudit {
  id: number;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface FxColumnIn {
  name: string;
  data_type: string;
  description: string;
  is_pii: boolean;
  pii_category: string | null;
  nullable: boolean;
  is_primary_key: boolean;
}

export interface FxDiscovered {
  urn: string;
  upstream_urns: string[];
  row_count: number | null;
  payload: {
    name: string;
    title: string;
    description: string;
    domain: string;
    tags: string[];
    dataset_type: DatasetType;
    source_system: string;
    update_frequency: UpdateFrequency;
    columns: FxColumnIn[];
  };
}

export interface Fixture {
  version: number;
  generated_at: string;
  teams: FxTeam[];
  users: FxUser[];
  datasets: FxDataset[];
  versions: FxVersion[];
  edges: FxEdge[];
  metrics: Record<string, FxMetrics>;
  checks: FxCheck[];
  access_requests: FxAccessRequest[];
  dashboards: FxDashboard[];
  saved_searches: FxSavedSearch[];
  notifications: FxNotification[];
  jobs: FxJob[];
  audit: FxAudit[];
  sources: Record<string, { schemas: string[]; items: FxDiscovered[] }>;
}

/** A scan or manifest import replayed in the browser, a few items per tick. */
export interface JobPlan {
  job_id: string;
  items: FxDiscovered[];
  owner_team_id: string | null;
  owner_by_urn: Record<string, string>;
  started_ms: number;
  applied: number;
}

/** Everything a visitor can change. Persisted to IndexedDB. */
export interface DemoState {
  teams: FxTeam[];
  users: FxUser[];
  datasets: FxDataset[];
  versions: FxVersion[];
  edges: FxEdge[];
  checks: FxCheck[];
  access_requests: FxAccessRequest[];
  dashboards: FxDashboard[];
  personal_layouts: { dashboard_id: string; user_id: string; layout: { lg: LayoutItem[] }; updated_at: string }[];
  saved_searches: FxSavedSearch[];
  notifications: FxNotification[];
  jobs: FxJob[];
  job_plans: JobPlan[];
  audit: FxAudit[];
  /** How many ids of the prerendered pool (see ids.ts) have been handed out. */
  id_pool: { datasets: number; dashboards: number };
  /** When the last dataset write happened, for the simulated saved-search alert worker. */
  last_dataset_write: string | null;
}
