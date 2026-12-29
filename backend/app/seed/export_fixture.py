"""Export the seeded catalogue as a JSON fixture for the in-browser demo.

The demo build (frontend, NEXT_PUBLIC_DEMO=1) has no backend: it answers API calls in the
browser from this fixture. Generating it from the real seed keeps every name, description,
lineage edge and quality run identical to what `python -m app.seed --reset` produces.

    python -m app.seed.export_fixture --out ../frontend/src/demo/fixture.json

It needs an empty, migrated Postgres database (it truncates and re-seeds it). The script
`scripts/export-demo-fixture.sh` runs it against a throwaway container.
"""

import argparse
import asyncio
import json
import uuid
from datetime import date, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import dispose_engine, get_sessionmaker
from app.models import (
    AccessRequest,
    AuditLog,
    Dashboard,
    Dataset,
    DatasetMetric,
    DatasetVersion,
    IngestionJob,
    LineageEdge,
    Notification,
    QualityCheck,
    QualityCheckRun,
    SavedSearch,
    Team,
    User,
)
from app.seed.run import NOW, reset, seed_all
from app.services.ingestion import discovered_from_postgres, introspect_postgres

FIXTURE_VERSION = 1


def _ts(value: datetime | None) -> str | None:
    return value.isoformat().replace("+00:00", "Z") if value else None


def _plain(value: Any) -> Any:
    if hasattr(value, "value"):
        return value.value
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, datetime):
        return _ts(value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_plain(v) for v in value]
    return value


def _id(value: uuid.UUID | None) -> str | None:
    return str(value) if value else None


async def _datasets(session: AsyncSession) -> list[dict[str, Any]]:
    rows = (await session.scalars(select(Dataset).order_by(Dataset.urn))).all()
    # seed_history spreads each dataset's edits over the past year and sets updated_at to the
    # last one, but the later metric and quality backfills touch every row, so the ORM's
    # onupdate moves updated_at to the moment of seeding. Export the last edit instead, which
    # is what the history tab shows and what "Recently updated" is meant to reflect.
    last_edit = dict(
        (
            await session.execute(
                select(DatasetVersion.dataset_id, func.max(DatasetVersion.changed_at)).group_by(
                    DatasetVersion.dataset_id
                )
            )
        ).all()
    )
    return [
        {
            "id": str(d.id),
            "urn": d.urn,
            "name": d.name,
            "title": d.title,
            "description": d.description,
            "domain": d.domain,
            "owner_team_id": str(d.owner_team_id),
            "tags": list(d.tags or []),
            "dataset_type": d.dataset_type.value,
            "source_system": d.source_system,
            "update_frequency": d.update_frequency.value,
            "quality_status": d.quality_status.value,
            "certified": d.certified,
            "certified_at": _ts(d.certified_at),
            "certified_by_id": _id(d.certified_by_id),
            "row_count": d.row_count,
            "last_refreshed_at": _ts(d.last_refreshed_at),
            "version": d.version,
            "created_at": _ts(d.created_at),
            "updated_at": _ts(last_edit.get(d.id, d.updated_at)),
            "columns": [
                {
                    "id": str(c.id),
                    "name": c.name,
                    "data_type": c.data_type,
                    "description": c.description,
                    "is_pii": c.is_pii,
                    "pii_category": c.pii_category,
                    "nullable": c.nullable,
                    "is_primary_key": c.is_primary_key,
                    "ordinal": c.ordinal,
                }
                for c in sorted(d.columns, key=lambda c: c.ordinal)
            ],
        }
        for d in rows
    ]


async def _metrics(session: AsyncSession) -> dict[str, dict[str, Any]]:
    """Columnar daily metrics per dataset. Only the latest null-rate profile is kept: it is
    the only one the null-rate check reads."""
    out: dict[str, dict[str, Any]] = {}
    rows = (
        await session.scalars(
            select(DatasetMetric).order_by(DatasetMetric.dataset_id, DatasetMetric.observed_on)
        )
    ).all()
    for m in rows:
        entry = out.setdefault(
            str(m.dataset_id),
            {"start": m.observed_on.isoformat(), "rows": [], "lag": [], "nulls": {}},
        )
        entry["rows"].append(m.row_count)
        entry["lag"].append(m.freshness_lag_hours)
        entry["nulls"] = m.null_rates or {}
    return out


async def _checks(session: AsyncSession) -> list[dict[str, Any]]:
    runs: dict[uuid.UUID, list[list[Any]]] = {}
    for r in (
        await session.scalars(select(QualityCheckRun).order_by(QualityCheckRun.ran_at))
    ).all():
        runs.setdefault(r.check_id, []).append(
            [_ts(r.ran_at), r.status.value, r.observed_value, r.message]
        )
    checks = (
        await session.scalars(
            select(QualityCheck).order_by(QualityCheck.dataset_id, QualityCheck.created_at)
        )
    ).all()
    return [
        {
            "id": str(c.id),
            "dataset_id": str(c.dataset_id),
            "name": c.name,
            "check_type": c.check_type.value,
            "column_name": c.column_name,
            "threshold": c.threshold,
            "severity": c.severity.value,
            "enabled": c.enabled,
            "last_status": c.last_status.value if c.last_status else None,
            "last_run_at": _ts(c.last_run_at),
            "created_at": _ts(c.created_at),
            "runs": runs.get(c.id, []),
        }
        for c in checks
    ]


async def _scan_snapshot(owner_placeholder: uuid.UUID) -> dict[str, Any]:
    """What the Postgres connector discovers in each registered source, captured once so the
    demo can replay a scan without a database."""
    out: dict[str, Any] = {}
    for name, dsn in get_settings().ingestion_source_map.items():
        try:
            meta = await introspect_postgres(dsn, None)
        except Exception as exc:
            print(f"Skipping source {name!r}: {exc}")
            continue
        items = discovered_from_postgres(name, meta, owner_placeholder, [])
        out[name] = {
            "schemas": meta["schemas"],
            "items": [
                {
                    "urn": i.urn,
                    "upstream_urns": i.upstream_urns,
                    "row_count": i.row_count,
                    "payload": i.payload.model_dump(mode="json", exclude={"owner_team_id"}),
                }
                for i in items
            ],
        }
    return out


async def export(session: AsyncSession) -> dict[str, Any]:
    teams = (await session.scalars(select(Team).order_by(Team.name))).all()
    users = (await session.scalars(select(User).order_by(User.full_name))).all()
    versions = (
        await session.scalars(
            select(DatasetVersion).order_by(DatasetVersion.dataset_id, DatasetVersion.version)
        )
    ).all()
    edges = (await session.scalars(select(LineageEdge).order_by(LineageEdge.created_at))).all()
    requests = (
        await session.scalars(select(AccessRequest).order_by(AccessRequest.created_at))
    ).all()
    dashboards = (await session.scalars(select(Dashboard).order_by(Dashboard.created_at))).all()
    saved = (await session.scalars(select(SavedSearch).order_by(SavedSearch.created_at))).all()
    notes = (await session.scalars(select(Notification).order_by(Notification.created_at))).all()
    jobs = (await session.scalars(select(IngestionJob).order_by(IngestionJob.created_at))).all()
    audit = (await session.scalars(select(AuditLog).order_by(AuditLog.id))).all()

    return {
        "version": FIXTURE_VERSION,
        "generated_at": _ts(NOW),
        "teams": [
            {
                "id": str(t.id),
                "slug": t.slug,
                "name": t.name,
                "description": t.description,
                "slack_channel": t.slack_channel,
            }
            for t in teams
        ],
        "users": [
            {
                "id": str(u.id),
                "email": u.email,
                "full_name": u.full_name,
                "role": u.role.value,
                "team_id": _id(u.team_id),
                "is_active": u.is_active,
                "last_login_at": _ts(u.last_login_at),
                "created_at": _ts(u.created_at),
            }
            for u in users
        ],
        "datasets": await _datasets(session),
        "versions": [
            {
                "id": str(v.id),
                "dataset_id": str(v.dataset_id),
                "version": v.version,
                "change_type": v.change_type,
                "summary": v.summary,
                "changes": _plain(v.changes),
                "changed_by_id": _id(v.changed_by_id),
                "changed_at": _ts(v.changed_at),
            }
            for v in versions
        ],
        "edges": [
            {
                "id": str(e.id),
                "upstream_id": str(e.upstream_id),
                "downstream_id": str(e.downstream_id),
                "transformation": e.transformation,
                "column_mappings": [
                    {
                        "source_column": m.upstream_column,
                        "target_column": m.downstream_column,
                        "transform": m.transform,
                    }
                    for m in e.column_mappings
                ],
            }
            for e in edges
        ],
        "metrics": await _metrics(session),
        "checks": await _checks(session),
        "access_requests": [
            {
                "id": str(r.id),
                "dataset_id": str(r.dataset_id),
                "requester_id": str(r.requester_id),
                "access_level": r.access_level.value,
                "justification": r.justification,
                "status": r.status.value,
                "decided_by_id": _id(r.decided_by_id),
                "decided_at": _ts(r.decided_at),
                "decision_note": r.decision_note,
                "expires_at": _ts(r.expires_at),
                "created_at": _ts(r.created_at),
            }
            for r in requests
        ],
        "dashboards": [
            {
                "id": str(d.id),
                "owner_id": str(d.owner_id),
                "name": d.name,
                "description": d.description,
                "is_shared": d.is_shared,
                "layout": d.layout,
                "updated_at": _ts(d.updated_at),
                "tiles": [
                    {
                        "id": str(t.id),
                        "tile_type": t.tile_type.value,
                        "title": t.title,
                        "config": t.config,
                    }
                    for t in d.tiles
                ],
            }
            for d in dashboards
        ],
        "saved_searches": [
            {
                "id": str(s.id),
                "user_id": str(s.user_id),
                "name": s.name,
                "query": s.query,
                "filters": s.filters,
                "alert_enabled": s.alert_enabled,
                "last_checked_at": _ts(s.last_checked_at),
                "last_match_count": s.last_match_count,
                "created_at": _ts(s.created_at),
            }
            for s in saved
        ],
        "notifications": [
            {
                "id": str(n.id),
                "user_id": str(n.user_id),
                "kind": n.kind,
                "title": n.title,
                "body": n.body,
                "link": n.link,
                "read_at": _ts(n.read_at),
                "created_at": _ts(n.created_at),
            }
            for n in notes
        ],
        "jobs": [
            {
                "id": str(j.id),
                "kind": j.kind.value,
                "source_name": j.source_name,
                "status": j.status.value,
                "progress": j.progress,
                "total": j.total,
                "stats": j.stats,
                "error": j.error,
                "log": j.log,
                "params": {k: v for k, v in j.params.items() if k != "content"},
                "created_by_id": _id(j.created_by_id),
                "created_at": _ts(j.created_at),
                "started_at": _ts(j.started_at),
                "finished_at": _ts(j.finished_at),
            }
            for j in jobs
        ],
        "audit": [
            {
                "id": a.id,
                "actor_id": _id(a.actor_id),
                "action": a.action,
                "entity_type": a.entity_type,
                "entity_id": a.entity_id,
                "details": _plain(a.details),
                "created_at": _ts(a.created_at),
            }
            for a in audit
        ],
        "sources": await _scan_snapshot(uuid.UUID(int=0)),
    }


async def build() -> tuple[dict[str, Any], dict[str, int]]:
    sm = get_sessionmaker()
    try:
        async with sm() as session:
            await reset(session)
            counts = await seed_all(session)
            await session.commit()
        async with sm() as session:
            return await export(session), counts
    finally:
        await dispose_engine()


def cli() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="where to write the JSON")
    args = parser.parse_args()
    fixture, counts = asyncio.run(build())
    out: Path = args.out
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(fixture, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"Wrote {out} ({out.stat().st_size / 1024:.0f} KiB) from {counts}")


if __name__ == "__main__":
    cli()
