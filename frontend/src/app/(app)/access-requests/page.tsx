"use client";

import { Check, Inbox, Send, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badges";
import { Dialog, Tabs } from "@/components/ui/overlays";
import { PageHeader } from "@/components/ui/page-header";
import { Avatar, Button, Card, EmptyState, Field, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatDate, formatDateTime, timeAgo } from "@/lib/format";
import { useAccessRequests, useApiMutation } from "@/lib/queries";
import type { AccessRequest, AccessStatus } from "@/lib/types";

const STATUS_TONE: Record<AccessStatus, "warning" | "good" | "critical" | "neutral"> = {
  pending: "warning",
  approved: "good",
  denied: "critical",
  cancelled: "neutral",
};

function DecisionDialog({
  request,
  approve,
  onClose,
}: {
  request: AccessRequest;
  approve: boolean;
  onClose: () => void;
}) {
  const [note, setNote] = useState("");
  const [days, setDays] = useState("90");
  const decide = useApiMutation(
    () =>
      api(`/access-requests/${request.id}/decision`, {
        method: "POST",
        body: { approve, note: note || null, expires_in_days: approve ? Number(days) : null },
      }),
    [["access"], ["overview"], ["notifications"]],
  );
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={approve ? "Approve access" : "Deny access"}
      description={`${request.requester.full_name} → ${request.access_level} on ${request.dataset.title}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant={approve ? "primary" : "danger"}
            loading={decide.isPending}
            disabled={!approve && note.trim().length === 0}
            onClick={() =>
              decide.mutate(undefined, {
                onSuccess: () => {
                  toast.success(approve ? "Access approved" : "Request denied");
                  onClose();
                },
              })
            }
          >
            {approve ? "Approve" : "Deny"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <blockquote className="rounded-lg border-l-2 border-border-strong bg-surface-2/60 px-3 py-2 text-[13px] text-muted">
          {request.justification}
        </blockquote>
        {approve && (
          <Field label="Access expires after" htmlFor="decision-days">
            <Select id="decision-days" value={days} onChange={(e) => setDays(e.target.value)} className="w-full">
              {[30, 90, 180, 365].map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field
          label={approve ? "Note (optional)" : "Reason"}
          htmlFor="decision-note"
          hint={approve ? undefined : "Required. The requester sees this."}
        >
          <Textarea id="decision-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function RequestRow({
  r,
  scope,
  onDecide,
}: {
  r: AccessRequest;
  scope: "mine" | "inbox";
  onDecide: (r: AccessRequest, approve: boolean) => void;
}) {
  const cancel = useApiMutation(() => api(`/access-requests/${r.id}/cancel`, { method: "POST" }), [["access"]]);
  return (
    <li className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-start" data-testid="access-request">
      <div className="flex min-w-0 flex-1 gap-3">
        <Avatar name={r.requester.full_name} size="md" />
        <div className="min-w-0">
          <p className="text-[13px]">
            <span className="font-medium text-fg">{scope === "mine" ? "You" : r.requester.full_name}</span>
            <span className="text-muted"> requested </span>
            <span className="font-medium">{r.access_level}</span>
            <span className="text-muted"> access to </span>
            <Link
              href={`/datasets/${r.dataset.id}?tab=access`}
              className="font-medium text-accent-text hover:underline"
            >
              {r.dataset.title}
            </Link>
          </p>
          <p className="mt-1 text-[13px] text-muted">“{r.justification}”</p>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-subtle">
            <span title={formatDateTime(r.created_at)}>{timeAgo(r.created_at)}</span>
            {r.decided_by && (
              <span>
                · {r.status} by {r.decided_by.full_name} {timeAgo(r.decided_at)}
              </span>
            )}
            {r.expires_at && r.status === "approved" && <span>· expires {formatDate(r.expires_at)}</span>}
          </p>
          {r.decision_note && <p className="mt-1 text-xs text-muted">Note: {r.decision_note}</p>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 md:pt-0.5">
        <Badge tone={STATUS_TONE[r.status]}>{r.status}</Badge>
        {r.can_decide && (
          <>
            <Button size="sm" onClick={() => onDecide(r, false)}>
              <X className="size-3.5" /> Deny
            </Button>
            <Button size="sm" variant="primary" onClick={() => onDecide(r, true)}>
              <Check className="size-3.5" /> Approve
            </Button>
          </>
        )}
        {scope === "mine" && r.status === "pending" && (
          <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
            Cancel
          </Button>
        )}
      </div>
    </li>
  );
}

function AccessView() {
  const { hasRole } = useAuth();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const isSteward = hasRole("steward");
  const scope = (params.get("scope") as "mine" | "inbox" | null) ?? (isSteward ? "inbox" : "mine");
  const [status, setStatus] = useState<string>("pending");
  const { data, isLoading } = useAccessRequests(scope, status === "all" ? undefined : status);
  const [deciding, setDeciding] = useState<{ r: AccessRequest; approve: boolean } | null>(null);

  return (
    <>
      <PageHeader
        title="Access requests"
        description={
          isSteward
            ? "Review requests for datasets your team owns. Every decision is audited."
            : "Track the access you've asked for."
        }
      />
      <Tabs
        value={scope}
        onValueChange={(v) => router.replace(`${pathname}?scope=${v}`)}
        tabs={[
          ...(isSteward
            ? [
                {
                  value: "inbox",
                  label: (
                    <span className="flex items-center gap-1.5">
                      <Inbox className="size-3.5" /> To review
                    </span>
                  ),
                },
              ]
            : []),
          {
            value: "mine",
            label: (
              <span className="flex items-center gap-1.5">
                <Send className="size-3.5" /> My requests
              </span>
            ),
          },
        ]}
      >
        <div className="flex items-center justify-end gap-2 py-3 text-[13px] text-muted">
          <label htmlFor="status-filter">Status</label>
          <Select id="status-filter" value={status} onChange={(e) => setStatus(e.target.value)} className="h-8">
            {["pending", "approved", "denied", "cancelled", "all"].map((s) => (
              <option key={s} value={s}>
                {s[0].toUpperCase() + s.slice(1)}
              </option>
            ))}
          </Select>
        </div>
        <Card>
          {isLoading ? (
            <div className="space-y-2 p-5">
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
            </div>
          ) : !data?.items.length ? (
            <EmptyState
              icon={<Inbox className="size-5" />}
              title={scope === "inbox" ? "Nothing to review" : "No requests"}
              description={
                scope === "inbox"
                  ? "New requests for your team's datasets will show up here."
                  : "Request access from any dataset page."
              }
            />
          ) : (
            <ul className="divide-y divide-border">
              {data.items.map((r) => (
                <RequestRow
                  key={r.id}
                  r={r}
                  scope={scope}
                  onDecide={(req, approve) => setDeciding({ r: req, approve })}
                />
              ))}
            </ul>
          )}
        </Card>
      </Tabs>
      {deciding && <DecisionDialog request={deciding.r} approve={deciding.approve} onClose={() => setDeciding(null)} />}
    </>
  );
}

export default function AccessRequestsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 rounded-xl" />}>
      <AccessView />
    </Suspense>
  );
}
