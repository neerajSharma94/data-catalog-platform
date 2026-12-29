"use client";

import { useQuery } from "@tanstack/react-query";
import { DatabaseZap, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badges";
import { TabPanel, Tabs } from "@/components/ui/overlays";
import { PageHeader } from "@/components/ui/page-header";
import { Avatar, Button, Card, CardHeader, EmptyState, Pagination, Select, Skeleton } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatDateTime, humanize, timeAgo } from "@/lib/format";
import { qk, useApiMutation, useAudit, useJobs, useTeams, useUsers } from "@/lib/queries";
import type { JobDetail, Role, User } from "@/lib/types";

const ROLES: Role[] = ["viewer", "steward", "admin"];

function UsersPanel() {
  const { user: me } = useAuth();
  const users = useUsers();
  const teams = useTeams();
  const update = useApiMutation(
    ({ id, body }: { id: string; body: Partial<{ role: Role; team_id: string | null; is_active: boolean }> }) =>
      api<User>(`/users/${id}`, { method: "PATCH", body }),
    [qk.users, qk.teams],
  );
  const save = (id: string, body: Parameters<typeof update.mutate>[0]["body"]) =>
    update.mutate({ id, body }, { onSuccess: (u) => toast.success(`Updated ${u.full_name}`) });

  if (users.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted">
              <th className="px-5 py-2.5 font-medium">User</th>
              <th className="px-3 py-2.5 font-medium">Role</th>
              <th className="px-3 py-2.5 font-medium">Team</th>
              <th className="px-3 py-2.5 font-medium">Last sign-in</th>
              <th className="px-5 py-2.5 text-right font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {users.data?.map((u) => {
              const self = u.id === me?.id;
              return (
                <tr key={u.id} className="border-b border-border/60 last:border-0">
                  <td className="px-5 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={u.full_name} size="md" />
                      <div>
                        <p className="font-medium text-fg">
                          {u.full_name} {self && <span className="text-xs font-normal text-muted">(you)</span>}
                        </p>
                        <p className="text-xs text-muted">{u.email}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <Select
                      value={u.role}
                      disabled={self}
                      onChange={(e) => save(u.id, { role: e.target.value as Role })}
                      className="h-8"
                      aria-label={`Role for ${u.full_name}`}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {humanize(r)}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="px-3 py-2.5">
                    <Select
                      value={u.team?.id ?? ""}
                      onChange={(e) => save(u.id, { team_id: e.target.value || null })}
                      className="h-8 max-w-52"
                      aria-label={`Team for ${u.full_name}`}
                    >
                      <option value="">No team</option>
                      {teams.data?.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-muted" title={formatDateTime(u.last_login_at)}>
                    {timeAgo(u.last_login_at)}
                  </td>
                  <td className="px-5 py-2.5 text-right">
                    <button
                      disabled={self}
                      onClick={() => save(u.id, { is_active: !u.is_active })}
                      className="disabled:cursor-not-allowed"
                      title={u.is_active ? "Deactivate" : "Reactivate"}
                    >
                      <Badge tone={u.is_active ? "good" : "neutral"}>{u.is_active ? "Active" : "Deactivated"}</Badge>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function SearchPanel() {
  const outbox = useQuery({
    queryKey: ["outbox"],
    queryFn: () =>
      api<{ pending: number; recent_errors: { id: number; dataset_id: string; attempts: number; error: string }[] }>(
        "/admin/outbox",
      ),
    refetchInterval: 5000,
  });
  const jobs = useJobs(1);
  const reindexJobs = (jobs.data?.items ?? []).filter((j) => j.kind === "reindex").slice(0, 5);
  const reindex = useApiMutation(() => api<JobDetail>("/admin/reindex", { method: "POST" }), [["jobs"]]);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader
          title="Rebuild search index"
          description="Builds a fresh index in the background and swaps the alias atomically, so search never goes down."
        />
        <div className="space-y-4 px-5 pb-5">
          <Button
            variant="primary"
            loading={reindex.isPending}
            onClick={() => reindex.mutate(undefined, { onSuccess: () => toast.success("Reindex queued") })}
          >
            <RefreshCw className="size-4" /> Reindex now
          </Button>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {reindexJobs.length === 0 && <li className="px-3 py-2 text-xs text-muted">No reindex runs yet</li>}
            {reindexJobs.map((j) => (
              <li key={j.id} className="flex items-center justify-between px-3 py-2 text-xs">
                <span className="text-muted">{formatDateTime(j.created_at)}</span>
                <span className="flex items-center gap-2">
                  {j.stats.indexed !== undefined && <span className="text-muted">{j.stats.indexed} docs</span>}
                  <Badge tone={j.status === "succeeded" ? "good" : j.status === "failed" ? "critical" : "accent"}>
                    {j.status}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Card>
      <Card>
        <CardHeader
          title="Sync outbox"
          description="Catalogue writes enqueue an outbox row in the same transaction; the worker drains it into OpenSearch."
        />
        <div className="px-5 pb-5">
          {outbox.isLoading || !outbox.data ? (
            <Skeleton className="h-20" />
          ) : (
            <>
              <p className="flex items-baseline gap-2">
                <span className="text-3xl font-semibold">{outbox.data.pending}</span>
                <span className="text-[13px] text-muted">pending change{outbox.data.pending === 1 ? "" : "s"}</span>
              </p>
              {outbox.data.recent_errors.length > 0 ? (
                <ul className="mt-3 space-y-1 text-xs">
                  {outbox.data.recent_errors.map((e) => (
                    <li key={e.id} className="text-critical-text">
                      #{e.id} · {e.attempts} attempts · {e.error}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-muted">No sync errors.</p>
              )}
            </>
          )}
        </div>
      </Card>
    </div>
  );
}

const ACTION_FILTERS = ["", "dataset.", "access.", "auth.", "user.", "ingestion.", "search.", "lineage.", "quality."];

function AuditPanel() {
  const [action, setAction] = useState("");
  const [page, setPage] = useState(1);
  const { data, isLoading } = useAudit({ action: action || undefined, page });
  return (
    <Card>
      <div className="flex items-center justify-end gap-2 border-b border-border px-5 py-3 text-[13px] text-muted">
        <label htmlFor="audit-action">Action</label>
        <Select
          id="audit-action"
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
            setPage(1);
          }}
          className="h-8"
        >
          {ACTION_FILTERS.map((a) => (
            <option key={a} value={a}>
              {a ? humanize(a.replace(".", "")) : "All actions"}
            </option>
          ))}
        </Select>
      </div>
      {isLoading ? (
        <Skeleton className="m-5 h-64" />
      ) : !data?.items.length ? (
        <EmptyState icon={<DatabaseZap className="size-5" />} title="No audit entries" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="px-5 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Who</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-5 py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id} className="border-b border-border/60 last:border-0">
                  <td className="whitespace-nowrap px-5 py-2 text-xs text-muted" title={formatDateTime(e.created_at)}>
                    {timeAgo(e.created_at)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">{e.actor?.full_name ?? "System"}</td>
                  <td className="px-3 py-2">
                    <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px]">{e.action}</code>
                  </td>
                  <td
                    className="max-w-md truncate px-5 py-2 font-mono text-[11.5px] text-muted"
                    title={JSON.stringify(e.details)}
                  >
                    {Object.entries(e.details)
                      .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
                      .join("  ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && (
        <div className="border-t border-border px-5 py-3 empty:hidden">
          <Pagination page={page} size={data.size} total={data.total} onChange={setPage} />
        </div>
      )}
    </Card>
  );
}

export default function AdminPage() {
  const { hasRole } = useAuth();
  const [tab, setTab] = useState("users");
  if (!hasRole("admin")) {
    return (
      <Card>
        <EmptyState title="Admins only" description="You don't have permission to view this page." />
      </Card>
    );
  }
  return (
    <>
      <PageHeader title="Administration" description="Users and roles, search infrastructure and the audit trail." />
      <Tabs
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: "users", label: "Users & roles" },
          { value: "search", label: "Search index" },
          { value: "audit", label: "Audit log" },
        ]}
      >
        <div className="pt-5">
          <TabPanel value="users">
            <UsersPanel />
          </TabPanel>
          <TabPanel value="search">
            <SearchPanel />
          </TabPanel>
          <TabPanel value="audit">
            <AuditPanel />
          </TabPanel>
        </div>
      </Tabs>
    </>
  );
}
