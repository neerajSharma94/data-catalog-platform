"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "./api";
import type {
  AccessRequest,
  AuditEntry,
  Dashboard,
  DashboardSummary,
  Dataset,
  DatasetSummary,
  DatasetVersion,
  ImpactReport,
  Job,
  JobDetail,
  LineageGraph,
  MetricPoint,
  MetricSeries,
  Notification,
  OverviewStats,
  Page,
  QualityCheck,
  QualityOverview,
  SavedSearch,
  SearchResponse,
  Suggestion,
  Team,
  User,
} from "./types";

export const qk = {
  overview: ["overview"] as const,
  dataset: (id: string) => ["dataset", id] as const,
  datasets: (params: object) => ["datasets", params] as const,
  history: (id: string) => ["dataset", id, "history"] as const,
  lineage: (id: string, up: number, down: number) => ["lineage", id, up, down] as const,
  impact: (id: string, column?: string | null) => ["impact", id, column ?? null] as const,
  metrics: (id: string, days: number) => ["dataset", id, "metrics", days] as const,
  quality: (id: string) => ["dataset", id, "quality"] as const,
  grants: (id: string) => ["dataset", id, "grants"] as const,
  search: (params: object) => ["search", params] as const,
  suggest: (q: string) => ["suggest", q] as const,
  teams: ["teams"] as const,
  users: ["users"] as const,
  jobs: (page: number) => ["jobs", page] as const,
  job: (id: string) => ["job", id] as const,
  dashboards: ["dashboards"] as const,
  dashboard: (id: string) => ["dashboard", id] as const,
  series: (ids: string[], metric: string, days: number) => ["series", ids, metric, days] as const,
  access: (scope: string, status?: string) => ["access", scope, status ?? "all"] as const,
  notifications: ["notifications"] as const,
  unread: ["notifications", "unread"] as const,
  saved: ["saved-searches"] as const,
  qualityOverview: ["quality-overview"] as const,
  audit: (params: object) => ["audit", params] as const,
  sources: ["sources"] as const,
  domains: ["domains"] as const,
};

export function useOverview(enabled = true) {
  return useQuery({ queryKey: qk.overview, queryFn: () => api<OverviewStats>("/stats/overview"), enabled });
}

export function useDataset(id: string) {
  return useQuery({ queryKey: qk.dataset(id), queryFn: () => api<Dataset>(`/datasets/${id}`), enabled: !!id });
}

export function useDatasetList(params: { q?: string; size?: number; domain?: string[] }, enabled = true) {
  return useQuery({
    queryKey: qk.datasets(params),
    queryFn: () => api<Page<DatasetSummary>>("/datasets", { query: params }),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useHistory(id: string) {
  return useQuery({
    queryKey: qk.history(id),
    queryFn: () => api<Page<DatasetVersion>>(`/datasets/${id}/history`, { query: { size: 50 } }),
  });
}

export function useLineage(id: string, up = 2, down = 2) {
  return useQuery({
    queryKey: qk.lineage(id, up, down),
    queryFn: () =>
      api<LineageGraph>(`/datasets/${id}/lineage`, { query: { upstream_depth: up, downstream_depth: down } }),
  });
}

export function useImpact(id: string, column: string | null, enabled = true) {
  return useQuery({
    queryKey: qk.impact(id, column),
    queryFn: () => api<ImpactReport>(`/datasets/${id}/impact`, { query: { column } }),
    enabled,
  });
}

export function useMetrics(id: string, days = 90) {
  return useQuery({
    queryKey: qk.metrics(id, days),
    queryFn: () => api<MetricPoint[]>(`/datasets/${id}/metrics`, { query: { days } }),
  });
}

export function useQualityChecks(id: string) {
  return useQuery({ queryKey: qk.quality(id), queryFn: () => api<QualityCheck[]>(`/datasets/${id}/quality-checks`) });
}

export function useGrants(id: string) {
  return useQuery({ queryKey: qk.grants(id), queryFn: () => api<AccessRequest[]>(`/datasets/${id}/access`) });
}

export interface SearchParamsInput {
  q: string;
  filters: Record<string, string[]>;
  sort: string;
  page: number;
}

export function useSearch(params: SearchParamsInput) {
  return useQuery({
    queryKey: qk.search(params),
    queryFn: () =>
      api<SearchResponse>("/search", {
        query: { q: params.q, sort: params.sort, page: params.page, size: 20, ...params.filters },
      }),
    placeholderData: keepPreviousData,
  });
}

export function useSuggest(q: string) {
  return useQuery({
    queryKey: qk.suggest(q),
    queryFn: () => api<Suggestion[]>("/search/suggest", { query: { q, size: 8 } }),
    enabled: q.trim().length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

export function useTeams() {
  return useQuery({ queryKey: qk.teams, queryFn: () => api<Team[]>("/teams"), staleTime: 300_000 });
}

export function useUsers(enabled = true) {
  return useQuery({ queryKey: qk.users, queryFn: () => api<User[]>("/users"), enabled });
}

export function useJobs(page = 1) {
  return useQuery({
    queryKey: qk.jobs(page),
    queryFn: () => api<Page<Job>>("/ingestion/jobs", { query: { page, size: 20 } }),
    // Poll while anything is in flight so progress bars move.
    refetchInterval: (query) =>
      query.state.data?.items.some((j) => j.status === "queued" || j.status === "running") ? 1000 : false,
  });
}

export function useJob(id: string | null) {
  return useQuery({
    queryKey: qk.job(id ?? ""),
    queryFn: () => api<JobDetail>(`/ingestion/jobs/${id}`),
    enabled: !!id,
    refetchInterval: (query) =>
      query.state.data && ["queued", "running"].includes(query.state.data.status) ? 1000 : false,
  });
}

export function useSources() {
  return useQuery({
    queryKey: qk.sources,
    queryFn: () => api<{ name: string; kind: string }[]>("/ingestion/sources"),
  });
}

export function useDashboards() {
  return useQuery({ queryKey: qk.dashboards, queryFn: () => api<DashboardSummary[]>("/dashboards") });
}

export function useDashboard(id: string) {
  return useQuery({ queryKey: qk.dashboard(id), queryFn: () => api<Dashboard>(`/dashboards/${id}`) });
}

export function useSeries(ids: string[], metric: string, days: number) {
  return useQuery({
    queryKey: qk.series(ids, metric, days),
    queryFn: () => api<MetricSeries[]>("/metrics/series", { query: { dataset_id: ids, metric, days } }),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
  });
}

export function useAccessRequests(scope: "mine" | "inbox", status?: string) {
  return useQuery({
    queryKey: qk.access(scope, status),
    queryFn: () => api<Page<AccessRequest>>("/access-requests", { query: { scope, status, size: 100 } }),
  });
}

export function useNotifications() {
  return useQuery({
    queryKey: qk.notifications,
    queryFn: () => api<Notification[]>("/notifications", { query: { limit: 20 } }),
  });
}

export function useUnreadCount() {
  return useQuery({
    queryKey: qk.unread,
    queryFn: () => api<{ count: number }>("/notifications/unread-count"),
    refetchInterval: 30_000,
  });
}

export function useSavedSearches() {
  return useQuery({ queryKey: qk.saved, queryFn: () => api<SavedSearch[]>("/saved-searches") });
}

export function useQualityOverview() {
  return useQuery({ queryKey: qk.qualityOverview, queryFn: () => api<QualityOverview>("/quality/overview") });
}

export function useAudit(params: { action?: string; page: number }, enabled = true) {
  return useQuery({
    queryKey: qk.audit(params),
    queryFn: () => api<Page<AuditEntry>>("/audit", { query: { ...params, size: 30 } }),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useDomains() {
  return useQuery({
    queryKey: qk.domains,
    queryFn: () => api<{ domain: string; datasets: number; certified: number }[]>("/domains"),
    staleTime: 300_000,
  });
}

/** Generic mutation that invalidates the given query keys on success. */
export function useApiMutation<TVars, TResult = unknown>(
  fn: (vars: TVars) => Promise<TResult>,
  invalidate: readonly (readonly unknown[])[] = [],
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all(invalidate.map((key) => qc.invalidateQueries({ queryKey: key })));
    },
  });
}
