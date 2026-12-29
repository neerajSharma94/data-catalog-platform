// Types mirroring the FastAPI response models (see /api/docs).

export type Role = "viewer" | "steward" | "admin";
export type QualityStatus = "healthy" | "warning" | "failing" | "unknown";
export type FreshnessStatus = "fresh" | "stale" | "unknown";
export type DatasetType = "table" | "view" | "stream" | "file" | "api" | "model";
export type UpdateFrequency = "realtime" | "hourly" | "daily" | "weekly" | "monthly" | "ad_hoc";
export type JobStatus = "queued" | "running" | "succeeded" | "failed";
export type JobKind = "postgres" | "manifest" | "reindex";
export type CheckStatus = "pass" | "warn" | "fail" | "error";
export type CheckType = "freshness" | "row_count_min" | "row_count_change" | "null_rate" | "schema_drift";
export type AccessStatus = "pending" | "approved" | "denied" | "cancelled";

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
}

export interface TeamRef {
  id: string;
  slug: string;
  name: string;
}

export interface Team extends TeamRef {
  description: string;
  slack_channel: string | null;
  dataset_count: number;
  member_count: number;
}

export interface UserRef {
  id: string;
  full_name: string;
  email: string;
}

export interface User extends UserRef {
  role: Role;
  team: TeamRef | null;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface Column {
  id?: string;
  name: string;
  data_type: string;
  description: string;
  is_pii: boolean;
  pii_category: string | null;
  nullable: boolean;
  is_primary_key: boolean;
  ordinal?: number;
}

export interface DatasetSummary {
  id: string;
  urn: string;
  name: string;
  title: string;
  domain: string;
  owner_team: TeamRef;
  tags: string[];
  dataset_type: DatasetType;
  source_system: string;
  update_frequency: UpdateFrequency;
  quality_status: QualityStatus;
  freshness_status: FreshnessStatus;
  certified: boolean;
  has_pii: boolean;
  row_count: number | null;
  last_refreshed_at: string | null;
  updated_at: string;
}

export interface Dataset extends DatasetSummary {
  description: string;
  version: number;
  certified_at: string | null;
  certified_by: UserRef | null;
  columns: Column[];
  created_at: string;
  permissions: { can_edit: boolean; can_certify: boolean; can_delete: boolean };
  upstream_count: number;
  downstream_count: number;
  open_access_request: boolean;
}

export interface FieldChange {
  field: string;
  old: unknown;
  new: unknown;
}

export interface DatasetVersion {
  id: string;
  version: number;
  change_type: string;
  summary: string;
  changes: FieldChange[];
  changed_by: UserRef | null;
  changed_at: string;
}

export interface FacetValue {
  value: string;
  count: number;
}

export interface SearchHit {
  id: string;
  urn: string;
  name: string;
  title: string;
  description: string;
  domain: string;
  owner_team: string;
  owner_team_name: string;
  tags: string[];
  dataset_type: DatasetType;
  source_system: string;
  update_frequency: UpdateFrequency;
  quality_status: QualityStatus;
  certified: boolean;
  has_pii: boolean;
  column_names: string[];
  row_count: number | null;
  downstream_count: number;
  last_refreshed_at: string | null;
  updated_at: string;
  score: number | null;
  highlights: Record<string, string[]>;
}

export interface SearchResponse {
  total: number;
  page: number;
  size: number;
  took_ms: number;
  items: SearchHit[];
  facets: Record<string, FacetValue[]>;
  did_you_mean: string | null;
}

export interface Suggestion {
  id: string;
  urn: string;
  name: string;
  title: string;
  domain: string;
  certified: boolean;
  owner_team_name: string;
  title_highlight: string | null;
  name_highlight: string | null;
}

export interface LineageNode {
  id: string;
  urn: string;
  name: string;
  title: string;
  domain: string;
  dataset_type: DatasetType;
  owner_team: string;
  certified: boolean;
  quality_status: QualityStatus;
  freshness_status: FreshnessStatus;
  has_pii: boolean;
  depth: number;
  upstream_count: number;
  downstream_count: number;
  columns: { name: string; data_type: string; is_pii: boolean }[];
}

export interface ColumnMapping {
  source_column: string;
  target_column: string;
  transform: string;
}

export interface LineageEdge {
  id: string;
  source: string;
  target: string;
  transformation: string;
  column_mappings: ColumnMapping[];
}

export interface LineageGraph {
  root_id: string;
  truncated: boolean;
  nodes: LineageNode[];
  edges: LineageEdge[];
}

export interface ImpactedDataset {
  id: string;
  urn: string;
  title: string;
  domain: string;
  owner_team: string;
  certified: boolean;
  quality_status: QualityStatus;
  depth: number;
  columns: string[];
}

export interface ImpactReport {
  root_id: string;
  column: string | null;
  total: number;
  max_depth: number;
  certified_impacted: number;
  teams: { team: string; count: number }[];
  datasets: ImpactedDataset[];
  dashboards: { id: string; name: string; tiles: number }[];
}

export interface Job {
  id: string;
  kind: JobKind;
  source_name: string;
  status: JobStatus;
  progress: number;
  total: number;
  stats: Record<string, number>;
  error: string | null;
  created_by: UserRef | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface JobDetail extends Job {
  log: { ts: string; level: "info" | "warning" | "error"; message: string }[];
  params: Record<string, unknown>;
}

export type TileConfig =
  | {
      kind: "chart";
      dataset_ids: string[];
      metric: "row_count" | "freshness_lag_hours";
      days: number;
      chart: "line" | "area" | "bar";
    }
  | {
      kind: "stat";
      stat: "datasets" | "certified" | "with_pii" | "stale" | "failing_quality" | "lineage_edges" | "row_count";
      dataset_id?: string | null;
    }
  | { kind: "link"; url: string; description: string }
  | { kind: "markdown"; body: string };

export interface Tile {
  id: string;
  tile_type: "chart" | "stat" | "link" | "markdown";
  title: string;
  config: TileConfig;
}

export interface LayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DashboardSummary {
  id: string;
  name: string;
  description: string;
  is_shared: boolean;
  owner: UserRef;
  tile_count: number;
  updated_at: string;
  is_owner: boolean;
}

export interface Dashboard extends DashboardSummary {
  tiles: Tile[];
  layout: { lg: LayoutItem[] };
  has_personal_layout: boolean;
  can_edit: boolean;
}

export interface MetricSeries {
  dataset_id: string;
  title: string;
  urn: string;
  points: { date: string; value: number }[];
}

export interface MetricPoint {
  observed_on: string;
  row_count: number;
  freshness_lag_hours: number;
}

export interface AccessRequest {
  id: string;
  dataset: { id: string; urn: string; title: string };
  requester: UserRef;
  access_level: "read" | "write";
  justification: string;
  status: AccessStatus;
  decided_by: UserRef | null;
  decided_at: string | null;
  decision_note: string | null;
  expires_at: string | null;
  created_at: string;
  can_decide: boolean;
}

export interface QualityRun {
  id: number;
  status: CheckStatus;
  observed_value: number | null;
  message: string;
  ran_at: string;
}

export interface QualityCheck {
  id: string;
  name: string;
  check_type: CheckType;
  column_name: string | null;
  threshold: number | null;
  severity: "warning" | "critical";
  enabled: boolean;
  last_status: CheckStatus | null;
  last_run_at: string | null;
  history: QualityRun[];
}

export interface QualityOverview {
  datasets_by_status: Record<QualityStatus, number>;
  checks_total: number;
  daily_runs: ({ date: string } & Record<CheckStatus, number>)[];
  attention: {
    check_id: string;
    dataset_id: string;
    dataset_title: string;
    dataset_urn: string;
    name: string;
    check_type: CheckType;
    status: CheckStatus;
    severity: string;
    last_run_at: string | null;
  }[];
}

export interface OverviewStats {
  datasets: number;
  certified: number;
  with_pii: number;
  stale: number;
  failing_quality: number;
  domains: { domain: string; datasets: number; certified: number }[];
  recently_updated: DatasetSummary[];
  pending_access_requests: number;
  lineage_edges: number;
}

export interface SavedSearch {
  id: string;
  name: string;
  query: string;
  filters: Record<string, string[]>;
  alert_enabled: boolean;
  last_checked_at: string | null;
  last_match_count: number;
  created_at: string;
  link: string;
}

export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export interface AuditEntry {
  id: number;
  actor: UserRef | null;
  action: string;
  entity_type: string;
  entity_id: string;
  details: Record<string, unknown>;
  created_at: string;
}
