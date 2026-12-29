"use client";

import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Database,
  FileUp,
  Loader2,
  Play,
  RefreshCw,
  Search,
  XCircle,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badges";
import { Dialog, TabPanel, Tabs } from "@/components/ui/overlays";
import { PageHeader } from "@/components/ui/page-header";
import { Button, Card, EmptyState, Field, Input, Pagination, Select, Skeleton } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { BASE_PATH } from "@/lib/demo";
import { cn, formatDateTime, humanize, timeAgo } from "@/lib/format";
import { useApiMutation, useJob, useJobs, useSources, useTeams } from "@/lib/queries";
import type { Job, JobDetail, JobStatus } from "@/lib/types";

const STATUS: Record<
  JobStatus,
  { tone: "neutral" | "accent" | "good" | "critical"; icon: typeof CheckCircle2; label: string }
> = {
  queued: { tone: "neutral", icon: CircleDashed, label: "Queued" },
  running: { tone: "accent", icon: Loader2, label: "Running" },
  succeeded: { tone: "good", icon: CheckCircle2, label: "Succeeded" },
  failed: { tone: "critical", icon: XCircle, label: "Failed" },
};

function JobStatusBadge({ status }: { status: JobStatus }) {
  const s = STATUS[status];
  const Icon = s.icon;
  return (
    <Badge tone={s.tone}>
      <Icon className={cn("size-3", status === "running" && "animate-spin")} aria-hidden />
      {s.label}
    </Badge>
  );
}

function Progress({ job }: { job: Job }) {
  const pct = job.total ? Math.round((job.progress / job.total) * 100) : job.status === "succeeded" ? 100 : 0;
  return (
    <div className="flex items-center gap-2">
      <div
        className="h-1.5 w-28 overflow-hidden rounded-full bg-surface-3"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Job progress"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500",
            job.status === "failed" ? "bg-critical" : "bg-accent",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="w-16 text-xs tabular-nums text-muted">
        {job.total ? `${job.progress}/${job.total}` : job.status === "running" ? "…" : ""}
      </span>
    </div>
  );
}

function statsLine(stats: Record<string, number>) {
  const order = ["created", "updated", "unchanged", "edges", "failed", "indexed"];
  return order
    .filter((k) => stats[k])
    .map((k) => `${stats[k]} ${k === "edges" ? "lineage edges" : k}`)
    .join(" · ");
}

function JobDrawer({ jobId, onClose }: { jobId: string | null; onClose: () => void }) {
  const { data } = useJob(jobId);
  const retry = useApiMutation(
    (id: string) => api<JobDetail>(`/ingestion/jobs/${id}/retry`, { method: "POST" }),
    [["jobs"]],
  );
  const logRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [data?.log.length]);
  return (
    <Dialog
      open={!!jobId}
      onOpenChange={(o) => !o && onClose()}
      title={data ? `${humanize(data.kind)} · ${data.source_name}` : "Job"}
      wide
    >
      {!data ? (
        <Skeleton className="h-48" />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <JobStatusBadge status={data.status} />
            <Progress job={data} />
            <span className="text-xs text-muted">
              Started {formatDateTime(data.started_at ?? data.created_at)} by {data.created_by?.full_name ?? "system"}
            </span>
            {data.status === "failed" && (
              <Button
                size="sm"
                className="ml-auto"
                loading={retry.isPending}
                onClick={() => retry.mutate(data.id, { onSuccess: () => toast.success("Job re-queued") })}
              >
                <RefreshCw className="size-3.5" /> Retry
              </Button>
            )}
          </div>
          {Object.keys(data.stats).length > 0 && (
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {Object.entries(data.stats).map(([k, v]) => (
                <div key={k} className="rounded-lg bg-surface-2 px-3 py-2">
                  <dt className="text-[11px] text-muted">{humanize(k)}</dt>
                  <dd className="text-lg font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {data.error && (
            <p className="rounded-lg bg-critical-soft px-3 py-2 text-[13px] text-critical-text">{data.error}</p>
          )}
          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">Log</p>
            <ol
              ref={logRef}
              className="max-h-80 overflow-y-auto rounded-lg border border-border bg-surface-2/50 p-3 font-mono text-[11.5px] leading-relaxed"
              aria-live="polite"
            >
              {data.log.length === 0 && <li className="text-muted">Waiting for the worker…</li>}
              {data.log.map((l, i) => (
                <li key={i} className="flex gap-3">
                  <span className="shrink-0 text-subtle">{new Date(l.ts).toLocaleTimeString()}</span>
                  <span
                    className={cn(
                      l.level === "error"
                        ? "text-critical-text"
                        : l.level === "warning"
                          ? "text-warning-text"
                          : "text-fg",
                    )}
                  >
                    {l.level !== "info" && <AlertTriangle className="mr-1 inline size-3" />}
                    {l.message}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function NewJobDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: (id: string) => void;
}) {
  const { user, hasRole } = useAuth();
  const sources = useSources();
  const teams = useTeams();
  const [tab, setTab] = useState("postgres");
  const [sourceChoice, setSource] = useState("");
  const [teamChoice, setTeam] = useState("");
  const [schemas, setSchemas] = useState("");
  const [file, setFile] = useState<File | null>(null);
  // Defaults derive from loaded data until the user picks something.
  const source = sourceChoice || sources.data?.[0]?.name || "";
  const team = teamChoice || user?.team?.id || teams.data?.[0]?.id || "";

  const scan = useApiMutation(
    () =>
      api<JobDetail>("/ingestion/jobs/postgres", {
        method: "POST",
        body: {
          source_name: source,
          owner_team_id: team,
          schemas: schemas
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        },
      }),
    [["jobs"]],
  );
  const upload = useApiMutation(() => {
    const form = new FormData();
    form.append("file", file!);
    form.append("source_name", file!.name);
    return api<JobDetail>("/ingestion/jobs/manifest", { method: "POST", body: form });
  }, [["jobs"]]);

  const done = (job: JobDetail) => {
    toast.success("Job queued");
    onOpenChange(false);
    onCreated(job.id);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New ingestion job"
      description="The worker creates or updates datasets, keeps human-written descriptions, and records lineage."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          {tab === "postgres" ? (
            <Button
              variant="primary"
              loading={scan.isPending}
              disabled={!source || !team}
              onClick={() => scan.mutate(undefined, { onSuccess: done })}
            >
              <Play className="size-4" /> Start scan
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={upload.isPending}
              disabled={!file}
              onClick={() => upload.mutate(undefined, { onSuccess: done })}
            >
              <FileUp className="size-4" /> Import manifest
            </Button>
          )}
        </>
      }
    >
      <Tabs
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: "postgres", label: "Scan a database" },
          { value: "manifest", label: "Upload a manifest" },
        ]}
      >
        <TabPanel value="postgres" className="space-y-4 pt-4">
          <Field
            label="Source"
            htmlFor="job-source"
            hint="Sources are registered by platform admins; credentials never leave the server."
          >
            <Select id="job-source" value={source} onChange={(e) => setSource(e.target.value)} className="w-full">
              {sources.data?.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name} ({s.kind})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Owner team" htmlFor="job-team">
            <Select
              id="job-team"
              value={team}
              onChange={(e) => setTeam(e.target.value)}
              disabled={!hasRole("admin")}
              className="w-full"
            >
              {teams.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Schemas"
            htmlFor="job-schemas"
            hint="Comma separated. Leave empty to scan every non-system schema."
          >
            <Input
              id="job-schemas"
              value={schemas}
              onChange={(e) => setSchemas(e.target.value)}
              placeholder="sales, marketing"
            />
          </Field>
        </TabPanel>
        <TabPanel value="manifest" className="space-y-4 pt-4">
          <label
            htmlFor="manifest-file"
            className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-border px-6 py-8 text-center hover:border-accent"
          >
            <FileUp className="mb-2 size-6 text-muted" />
            <span className="text-[13px] font-medium">{file ? file.name : "Choose a JSON or CSV manifest"}</span>
            <span className="mt-1 text-xs text-muted">
              Each row becomes a dataset; invalid rows are reported, not fatal.
            </span>
            <input
              id="manifest-file"
              type="file"
              accept=".json,.csv,application/json,text/csv"
              className="sr-only"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <p className="text-xs text-muted">
            Not sure of the format?{" "}
            <a
              href={`${BASE_PATH}/samples/manifest-example.json`}
              download
              className="text-accent-text hover:underline"
            >
              Download an example manifest
            </a>
            .
          </p>
        </TabPanel>
      </Tabs>
    </Dialog>
  );
}

function IngestionView() {
  const { hasRole } = useAuth();
  const [page, setPage] = useState(1);
  const { data, isLoading } = useJobs(page);
  const [selected, setSelected] = useState<string | null>(null);
  const [newOpenState, setNewOpenState] = useState(false);
  const params = useSearchParams();
  const router = useRouter();
  // ?new=1 (from the command palette) opens the dialog; closing it clears the param.
  const newOpen = newOpenState || params.get("new") === "1";
  const setNewOpen = (o: boolean) => {
    setNewOpenState(o);
    if (!o && params.get("new")) router.replace("/ingestion");
  };

  return (
    <>
      <PageHeader
        title="Ingestion"
        description="Scan registered sources or import manifests. Progress updates live."
        actions={
          hasRole("steward") && (
            <Button variant="primary" onClick={() => setNewOpen(true)}>
              <Database className="size-4" /> New job
            </Button>
          )
        }
      />
      <Card>
        {isLoading ? (
          <div className="space-y-2 p-5">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : !data?.items.length ? (
          <EmptyState
            icon={<Search className="size-5" />}
            title="No jobs yet"
            description="Scan the sample warehouse to see ingestion in action."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted">
                  <th className="px-5 py-2.5 font-medium">Job</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 font-medium">Progress</th>
                  <th className="px-3 py-2.5 font-medium">Result</th>
                  <th className="px-5 py-2.5 text-right font-medium">Started</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((j) => (
                  <tr
                    key={j.id}
                    onClick={() => setSelected(j.id)}
                    className="cursor-pointer border-b border-border/60 last:border-0 hover:bg-surface-2/50"
                  >
                    <td className="px-5 py-3">
                      <button className="text-left" onClick={() => setSelected(j.id)}>
                        <span className="block font-medium text-fg">{j.source_name}</span>
                        <span className="text-xs text-muted">
                          {humanize(j.kind)} · {j.created_by?.full_name ?? "System"}
                        </span>
                      </button>
                    </td>
                    <td className="px-3 py-3">
                      <JobStatusBadge status={j.status} />
                    </td>
                    <td className="px-3 py-3">
                      <Progress job={j} />
                    </td>
                    <td className="max-w-72 truncate px-3 py-3 text-xs text-muted">
                      {j.error ? <span className="text-critical-text">{j.error}</span> : statsLine(j.stats) || "—"}
                    </td>
                    <td
                      className="whitespace-nowrap px-5 py-3 text-right text-xs text-muted"
                      title={formatDateTime(j.created_at)}
                    >
                      {timeAgo(j.created_at)}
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
      <JobDrawer jobId={selected} onClose={() => setSelected(null)} />
      <NewJobDialog open={newOpen} onOpenChange={setNewOpen} onCreated={setSelected} />
    </>
  );
}

export default function IngestionPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 rounded-xl" />}>
      <IngestionView />
    </Suspense>
  );
}
