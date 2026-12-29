"use client";

import { Clock, KeyRound, Lock } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badges";
import {
  Avatar,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Select,
  Skeleton,
  Textarea,
} from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatDate, timeAgo } from "@/lib/format";
import { qk, useApiMutation, useGrants } from "@/lib/queries";
import type { Dataset } from "@/lib/types";

export function RequestAccessForm({ dataset, onDone }: { dataset: Dataset; onDone?: () => void }) {
  const [level, setLevel] = useState<"read" | "write">("read");
  const [justification, setJustification] = useState("");
  const submit = useApiMutation(
    () =>
      api(`/datasets/${dataset.id}/access-requests`, {
        method: "POST",
        body: { access_level: level, justification },
      }),
    [qk.dataset(dataset.id), ["access"]],
  );
  const tooShort = justification.trim().length < 10;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit.mutate(undefined, {
          onSuccess: () => {
            toast.success(`Request sent to ${dataset.owner_team.name}`);
            setJustification("");
            onDone?.();
          },
        });
      }}
    >
      <Field label="Access level" htmlFor="access-level">
        <Select
          id="access-level"
          value={level}
          onChange={(e) => setLevel(e.target.value as "read" | "write")}
          className="w-full"
        >
          <option value="read">Read: query the data</option>
          <option value="write">Write: publish changes to it</option>
        </Select>
      </Field>
      <Field label="Why do you need access?" htmlFor="access-why" hint="At least 10 characters. Stewards see this.">
        <Textarea
          id="access-why"
          rows={4}
          value={justification}
          onChange={(e) => setJustification(e.target.value)}
          placeholder="e.g. Building the Q3 retention analysis for the growth team"
        />
      </Field>
      {dataset.has_pii && (
        <p className="flex items-start gap-2 rounded-lg bg-critical-soft px-3 py-2 text-xs text-critical-text">
          <Lock className="mt-0.5 size-3.5 shrink-0" />
          This dataset contains personal data. Approved access expires automatically and is audited.
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={submit.isPending} disabled={tooShort}>
          Submit request
        </Button>
      </div>
    </form>
  );
}

export function AccessTab({ dataset }: { dataset: Dataset }) {
  const { user } = useAuth();
  const grants = useGrants(dataset.id);
  const mine = grants.data?.find((g) => g.requester.id === user?.id);

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_380px] [&>*]:min-w-0">
      <Card>
        <CardHeader
          title="Who has access"
          description={`Active grants approved by ${dataset.owner_team.name}. Expired grants are hidden.`}
        />
        {grants.isLoading ? (
          <Skeleton className="m-5 h-24" />
        ) : !grants.data?.length ? (
          <EmptyState icon={<KeyRound className="size-5" />} title="No active grants" />
        ) : (
          <ul className="divide-y divide-border border-t border-border">
            {grants.data.map((g) => (
              <li key={g.id} className="flex items-center gap-3 px-5 py-3">
                <Avatar name={g.requester.full_name} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-fg">{g.requester.full_name}</p>
                  <p className="truncate text-xs text-muted">
                    Approved by {g.decided_by?.full_name ?? "—"} {timeAgo(g.decided_at)}
                  </p>
                </div>
                <Badge tone={g.access_level === "write" ? "warning" : "neutral"}>{g.access_level}</Badge>
                <span className="hidden w-28 text-right text-xs text-muted sm:block">
                  {g.expires_at ? `until ${formatDate(g.expires_at)}` : "no expiry"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card className="h-fit">
        <CardHeader title={dataset.permissions.can_edit ? "Your access" : "Request access"} />
        <div className="px-5 pb-5">
          {dataset.permissions.can_edit ? (
            <p className="text-[13px] text-muted">
              You can manage this dataset, so you don&apos;t need to request access. Requests from others land in{" "}
              <Link href="/access-requests?scope=inbox" className="text-accent-text hover:underline">
                your review queue
              </Link>
              .
            </p>
          ) : mine ? (
            <p className="text-[13px] text-muted">
              You have <span className="font-medium text-fg">{mine.access_level}</span> access
              {mine.expires_at ? ` until ${formatDate(mine.expires_at)}` : ""}.
            </p>
          ) : dataset.open_access_request ? (
            <p className="flex items-center gap-2 text-[13px] text-muted">
              <Clock className="size-4 text-warning-text" />
              Your request is waiting for a steward.{" "}
              <Link href="/access-requests" className="text-accent-text hover:underline">
                View
              </Link>
            </p>
          ) : (
            <RequestAccessForm dataset={dataset} />
          )}
        </div>
      </Card>
    </div>
  );
}
