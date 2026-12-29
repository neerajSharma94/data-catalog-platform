"""Dataset write path. Every mutation goes through here so that versioning, audit logging
and search-index outbox entries are always written in the same transaction."""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ConflictError, NotFoundError
from app.models import Dataset, DatasetColumn, DatasetVersion, Team, User
from app.schemas.datasets import ColumnIn, DatasetCreate
from app.services.audit import record_audit
from app.services.outbox import enqueue_index

TRACKED_FIELDS = (
    "title",
    "description",
    "domain",
    "tags",
    "dataset_type",
    "update_frequency",
    "owner_team",
    "certified",
)
COLUMN_FIELDS = ("data_type", "description", "is_pii", "pii_category", "nullable", "is_primary_key")


def _plain(value: Any) -> Any:
    if hasattr(value, "value"):  # enums
        return value.value
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, list):
        return [_plain(v) for v in value]
    return value


def column_snapshot(col: DatasetColumn | ColumnIn) -> dict[str, Any]:
    return {"name": col.name, **{f: _plain(getattr(col, f)) for f in COLUMN_FIELDS}}


def snapshot(dataset: Dataset, owner_slug: str) -> dict[str, Any]:
    return {
        "urn": dataset.urn,
        "name": dataset.name,
        "title": dataset.title,
        "description": dataset.description,
        "domain": dataset.domain,
        "tags": list(dataset.tags or []),
        "dataset_type": _plain(dataset.dataset_type),
        "update_frequency": _plain(dataset.update_frequency),
        "source_system": dataset.source_system,
        "owner_team": owner_slug,
        "certified": bool(dataset.certified),
        "columns": [column_snapshot(c) for c in dataset.columns],
    }


def diff_snapshots(old: dict[str, Any], new: dict[str, Any]) -> list[dict[str, Any]]:
    """Field-level diff between two snapshots. Columns are diffed by name."""
    changes: list[dict[str, Any]] = []
    for field in TRACKED_FIELDS:
        if old.get(field) != new.get(field):
            changes.append({"field": field, "old": old.get(field), "new": new.get(field)})

    old_cols = {c["name"]: c for c in old.get("columns", [])}
    new_cols = {c["name"]: c for c in new.get("columns", [])}
    for name in new_cols.keys() - old_cols.keys():
        changes.append({"field": f"columns.{name}", "old": None, "new": new_cols[name]})
    for name in old_cols.keys() - new_cols.keys():
        changes.append({"field": f"columns.{name}", "old": old_cols[name], "new": None})
    for name in sorted(old_cols.keys() & new_cols.keys()):
        for f in COLUMN_FIELDS:
            if old_cols[name].get(f) != new_cols[name].get(f):
                changes.append(
                    {
                        "field": f"columns.{name}.{f}",
                        "old": old_cols[name].get(f),
                        "new": new_cols[name].get(f),
                    }
                )
    changes.sort(key=lambda c: (c["field"].startswith("columns."), c["field"]))
    return changes


def summarise(changes: list[dict[str, Any]]) -> str:
    """Human summary such as "Changed tags and 2 columns"."""
    if not changes:
        return "No changes"
    parts = sorted({c["field"].split(".")[0] for c in changes} - {"columns"})
    parts = [p.replace("_", " ") for p in parts]
    touched = {c["field"].split(".")[1] for c in changes if c["field"].startswith("columns.")}
    if touched:
        parts.append(f"{len(touched)} column{'s' if len(touched) != 1 else ''}")
    joined = parts[0] if len(parts) == 1 else f"{', '.join(parts[:-1])} and {parts[-1]}"
    return f"Changed {joined}"


def _apply_columns(dataset: Dataset, columns: list[ColumnIn]) -> None:
    existing = {c.name: c for c in dataset.columns}
    keep: list[DatasetColumn] = []
    for ordinal, col in enumerate(columns):
        current = existing.get(col.name)
        if current is None:
            current = DatasetColumn(name=col.name)
        for f in COLUMN_FIELDS:
            setattr(current, f, getattr(col, f))
        if col.is_pii and not col.pii_category:
            current.pii_category = "personal"
        if not col.is_pii:
            current.pii_category = None
        current.ordinal = ordinal
        keep.append(current)
    dataset.columns = keep


async def _team_slug(session: AsyncSession, team_id: uuid.UUID) -> str:
    team = await session.get(Team, team_id)
    if team is None:
        raise NotFoundError("Owner team not found")
    return team.slug


def _write_version(
    session: AsyncSession,
    dataset: Dataset,
    actor: User | None,
    change_type: str,
    changes: list[dict[str, Any]],
    snap: dict[str, Any],
    summary: str,
) -> None:
    session.add(
        DatasetVersion(
            dataset_id=dataset.id,
            version=dataset.version,
            change_type=change_type,
            summary=summary,
            changes=changes,
            snapshot=snap,
            changed_by_id=actor.id if actor else None,
        )
    )


async def create_dataset(
    session: AsyncSession,
    actor: User | None,
    data: DatasetCreate,
    *,
    urn: str | None = None,
    ingestion_job_id: uuid.UUID | None = None,
    row_count: int | None = None,
    last_refreshed_at: datetime | None = None,
) -> Dataset:
    urn = (urn or f"{data.source_system}.{data.name}").lower()
    clash = await session.scalar(select(Dataset.id).where(Dataset.urn == urn))
    if clash is not None:
        raise ConflictError(f"A dataset with URN '{urn}' already exists", details={"urn": urn})
    owner_slug = await _team_slug(session, data.owner_team_id)

    dataset = Dataset(
        id=uuid.uuid4(),
        urn=urn,
        name=data.name,
        title=data.title,
        description=data.description,
        domain=data.domain,
        owner_team_id=data.owner_team_id,
        tags=data.tags,
        dataset_type=data.dataset_type,
        source_system=data.source_system,
        update_frequency=data.update_frequency,
        version=1,
        created_by_id=actor.id if actor else None,
        updated_by_id=actor.id if actor else None,
        ingestion_job_id=ingestion_job_id,
        row_count=row_count,
        last_refreshed_at=last_refreshed_at,
        columns=[],
    )
    _apply_columns(dataset, data.columns)
    session.add(dataset)
    snap = snapshot(dataset, owner_slug)
    _write_version(session, dataset, actor, "create", [], snap, "Dataset registered")
    record_audit(session, actor, "dataset.create", "dataset", dataset.id, {"urn": urn})
    enqueue_index(session, [dataset.id])
    return dataset


async def update_dataset(
    session: AsyncSession,
    actor: User | None,
    dataset: Dataset,
    fields: dict[str, Any],
    *,
    columns: list[ColumnIn] | None = None,
    expected_version: int | None = None,
    change_type: str = "update",
    summary: str | None = None,
) -> list[dict[str, Any]]:
    """Apply a partial update. Returns the diff (empty when nothing changed)."""
    if expected_version is not None and expected_version != dataset.version:
        raise ConflictError(
            "Dataset was modified by someone else. Reload and try again.",
            details={"current_version": dataset.version},
        )
    before = snapshot(dataset, await _team_slug(session, dataset.owner_team_id))

    for key, value in fields.items():
        setattr(dataset, key, value)
    if columns is not None:
        _apply_columns(dataset, columns)

    after = snapshot(dataset, await _team_slug(session, dataset.owner_team_id))
    changes = diff_snapshots(before, after)
    if not changes:
        return []
    dataset.version += 1
    dataset.updated_by_id = actor.id if actor else None
    dataset.updated_at = datetime.now(UTC)
    summary = summary or summarise(changes)
    _write_version(session, dataset, actor, change_type, changes, after, summary)
    record_audit(
        session,
        actor,
        f"dataset.{change_type}",
        "dataset",
        dataset.id,
        {"version": dataset.version, "fields": sorted({c["field"] for c in changes})},
    )
    enqueue_index(session, [dataset.id])
    return changes


async def set_certification(
    session: AsyncSession, actor: User, dataset: Dataset, certified: bool, note: str | None
) -> list[dict[str, Any]]:
    changes = await update_dataset(
        session,
        actor,
        dataset,
        {
            "certified": certified,
            "certified_at": datetime.now(UTC) if certified else None,
            "certified_by_id": actor.id if certified else None,
        },
        change_type="certify" if certified else "decertify",
        summary="Certified" if certified else "Certification removed",
    )
    if changes and note:
        record_audit(
            session, actor, "dataset.certification_note", "dataset", dataset.id, {"note": note}
        )
    return changes


async def get_dataset_or_404(session: AsyncSession, dataset_id: uuid.UUID) -> Dataset:
    dataset = await session.get(Dataset, dataset_id)
    if dataset is None:
        raise NotFoundError("Dataset not found")
    return dataset
