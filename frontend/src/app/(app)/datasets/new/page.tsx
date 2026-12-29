"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import {
  ColumnsEditor,
  DatasetFields,
  emptyColumn,
  parseTags,
  type DatasetFormValues,
} from "@/components/datasets/dataset-form";
import { PageHeader } from "@/components/ui/page-header";
import { Button, Card, CardHeader, EmptyState } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { qk, useApiMutation, useTeams } from "@/lib/queries";
import type { Dataset } from "@/lib/types";

export default function NewDatasetPage() {
  const { user, hasRole } = useAuth();
  const router = useRouter();
  const teams = useTeams();
  const [values, setValues] = useState<DatasetFormValues>({
    name: "",
    source_system: "warehouse",
    title: "",
    description: "",
    domain: "",
    tags: "",
    dataset_type: "table",
    update_frequency: "daily",
    owner_team_id: user?.team?.id ?? "",
    columns: [{ ...emptyColumn(), name: "id", data_type: "bigint", is_primary_key: true, nullable: false }],
  });

  // Default the owner to the user's team (or the first team for admins without one).
  const ownerTeamId = values.owner_team_id || teams.data?.[0]?.id || "";

  const create = useApiMutation(
    () =>
      api<Dataset>("/datasets", {
        method: "POST",
        body: {
          ...values,
          owner_team_id: ownerTeamId,
          tags: parseTags(values.tags),
          columns: values.columns.filter((c) => c.name.trim()),
        },
      }),
    [qk.overview],
  );

  if (!hasRole("steward")) {
    return (
      <Card>
        <EmptyState title="Stewards only" description="Ask a data steward on your team to register datasets." />
      </Card>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(undefined, {
          onSuccess: (d) => {
            toast.success("Dataset registered");
            router.push(`/datasets/${d.id}`);
          },
        });
      }}
      className="mx-auto max-w-4xl"
    >
      <PageHeader
        title="Register a dataset"
        description="Prefer automation? Point an ingestion scan at a source and the catalogue fills itself in."
      />
      <div className="space-y-5">
        <Card>
          <CardHeader title="Details" />
          <div className="px-5 pb-5">
            <DatasetFields
              values={{ ...values, owner_team_id: ownerTeamId }}
              onChange={(p) => setValues((v) => ({ ...v, ...p }))}
              mode="create"
            />
          </div>
        </Card>
        <Card>
          <CardHeader title="Schema" description="Columns, types and personal-data flags." />
          <div className="px-5 pb-5">
            <ColumnsEditor columns={values.columns} onChange={(columns) => setValues((v) => ({ ...v, columns }))} />
          </div>
        </Card>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => router.back()}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            Register dataset
          </Button>
        </div>
      </div>
    </form>
  );
}
