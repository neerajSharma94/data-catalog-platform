"""Ingestion connectors: introspect a registered Postgres source, or import a JSON/CSV
manifest, and create/update catalogue entries. Runs inside the worker; progress and a
structured log are persisted on the job row so the UI can poll it."""

import csv
import io
import json
import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import asyncpg
import structlog
from pydantic import BaseModel, Field, ValidationError, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.models import Dataset, IngestionJob, LineageEdge, Team, User
from app.models.enums import DatasetType, JobKind, JobStatus, UpdateFrequency
from app.schemas.datasets import ColumnIn, DatasetCreate
from app.services import datasets as dataset_service
from app.services import lineage as lineage_service

log = structlog.get_logger(__name__)

# Ordered: the first match wins, so specific patterns precede generic ones.
PII_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"e[-_]?mail"), "contact"),
    (re.compile(r"phone|mobile|msisdn"), "contact"),
    (re.compile(r"(first|last|full|given|family)_?name|surname"), "identity"),
    (re.compile(r"ssn|national_id|passport|tax_id"), "government_id"),
    (re.compile(r"birth|dob\b"), "identity"),
    (re.compile(r"ip_addr|ip_address|device_id"), "online_identifier"),
    (re.compile(r"address|street|postcode|zip_?code"), "location"),
    (re.compile(r"card_number|iban|account_number"), "financial"),
]


def detect_pii(column_name: str) -> str | None:
    name = column_name.lower()
    for pattern, category in PII_PATTERNS:
        if pattern.search(name):
            return category
    return None


# Initialisms that should stay upper case in generated titles ("gl_entries" -> "GL Entries").
ACRONYMS = {
    *("id", "sla", "api", "etl", "sql", "url", "ip", "pii", "bi", "ml"),
    *("kpi", "ltv", "utm", "sku", "gmv", "nps", "csat", "roi", "aov", "cac"),
    *("mrr", "arr", "dau", "mau"),
    *("crm", "dq", "fx", "gl", "ar", "ap", "vat", "aml", "kyc", "gdpr"),
}


def _word(word: str) -> str:
    lower = word.lower()
    if lower in ACRONYMS:
        return lower.upper()
    # Plural initialisms: "kpis" -> "KPIs", "ids" -> "IDs".
    if lower.endswith("s") and lower[:-1] in ACRONYMS and len(lower) > 2:
        return lower[:-1].upper() + "s"
    return word.capitalize()


MINOR_WORDS = {"a", "an", "and", "by", "for", "in", "of", "or", "per", "the", "to", "vs"}
PREFIXES = {"fct": "Fact:", "dim": "Dimension:", "stg": "Staging:", "agg": "Aggregate:"}


def humanise(identifier: str) -> str:
    """Turn a table name into a readable title: "stg_cost_by_team" -> "Staging: Cost by Team"."""
    words = [w for w in re.split(r"[_\-\s]+", identifier) if w]
    prefix = PREFIXES.get(words[0]) if words else None
    if prefix:
        words = words[1:]
    titled = [
        w.lower() if i > 0 and w.lower() in MINOR_WORDS else _word(w) for i, w in enumerate(words)
    ]
    return " ".join([prefix, *titled] if prefix else titled)


@dataclass
class JobContext:
    session: AsyncSession
    job: IngestionJob
    actor: User | None
    stats: dict[str, int] = field(
        default_factory=lambda: {
            "created": 0,
            "updated": 0,
            "unchanged": 0,
            "failed": 0,
            "edges": 0,
        }
    )

    def log(self, level: str, message: str, **extra: Any) -> None:
        entry = {"ts": datetime.now(UTC).isoformat(), "level": level, "message": message, **extra}
        # Reassign so SQLAlchemy notices the JSONB change.
        self.job.log = [*self.job.log[-499:], entry]

    async def checkpoint(self) -> None:
        self.job.stats = dict(self.stats)
        await self.session.commit()


@dataclass
class DiscoveredDataset:
    urn: str
    payload: DatasetCreate
    upstream_urns: list[str] = field(default_factory=list)
    row_count: int | None = None


async def upsert_discovered(ctx: JobContext, item: DiscoveredDataset) -> Dataset:
    existing = await ctx.session.scalar(select(Dataset).where(Dataset.urn == item.urn.lower()))
    now = datetime.now(UTC)
    if existing is None:
        ds = await dataset_service.create_dataset(
            ctx.session,
            ctx.actor,
            item.payload,
            urn=item.urn,
            ingestion_job_id=ctx.job.id,
            row_count=item.row_count,
            last_refreshed_at=now,
        )
        ctx.stats["created"] += 1
        return ds

    # Merge: the source is authoritative for structure; humans own descriptions, tags & PII flags.
    current_cols = {c.name: c for c in existing.columns}
    merged: list[ColumnIn] = []
    for col in item.payload.columns:
        prev = current_cols.get(col.name)
        merged.append(
            ColumnIn(
                name=col.name,
                data_type=col.data_type,
                nullable=col.nullable,
                is_primary_key=col.is_primary_key,
                description=(prev.description if prev and prev.description else col.description),
                is_pii=(prev.is_pii if prev else col.is_pii),
                pii_category=(prev.pii_category if prev else col.pii_category),
            )
        )
    fields: dict[str, Any] = {}
    if not existing.description and item.payload.description:
        fields["description"] = item.payload.description
    changes = await dataset_service.update_dataset(
        ctx.session, ctx.actor, existing, fields, columns=merged, change_type="ingestion"
    )
    existing.row_count = item.row_count if item.row_count is not None else existing.row_count
    existing.last_refreshed_at = now
    existing.ingestion_job_id = ctx.job.id
    ctx.stats["updated" if changes else "unchanged"] += 1
    return existing


async def link_upstreams(ctx: JobContext, items: list[DiscoveredDataset]) -> None:
    urns = {u.lower() for i in items for u in [i.urn, *i.upstream_urns]}
    if not urns:
        return
    rows = await ctx.session.execute(select(Dataset.urn, Dataset.id).where(Dataset.urn.in_(urns)))
    id_by_urn = {r[0]: r[1] for r in rows}
    for item in items:
        target = id_by_urn.get(item.urn.lower())
        for up in item.upstream_urns:
            source = id_by_urn.get(up.lower())
            if source is None or target is None:
                ctx.log("warning", f"Unknown upstream '{up}' for {item.urn}; edge skipped")
                continue
            exists = await ctx.session.scalar(
                select(LineageEdge.id).where(
                    LineageEdge.upstream_id == source, LineageEdge.downstream_id == target
                )
            )
            if exists:
                continue
            try:
                await lineage_service.add_edge(
                    ctx.session,
                    source,
                    target,
                    f"ingestion:{ctx.job.kind.value}",
                    ctx.actor.id if ctx.actor else None,
                )
            except Exception as exc:
                ctx.log("warning", f"Edge {up} -> {item.urn} skipped: {exc}")
                continue
            ctx.stats["edges"] += 1
            from app.services.outbox import enqueue_index

            enqueue_index(ctx.session, [source, target])


# --------------------------------------------------------------------------- postgres


_TABLES_SQL = """
SELECT t.table_schema, t.table_name, t.table_type,
       obj_description(c.oid, 'pg_class') AS comment,
       GREATEST(c.reltuples, 0)::bigint AS row_estimate
FROM information_schema.tables t
JOIN pg_namespace n ON n.nspname = t.table_schema
JOIN pg_class c ON c.relname = t.table_name AND c.relnamespace = n.oid
WHERE t.table_schema = ANY($1::text[])
ORDER BY t.table_schema, t.table_name
"""

_COLUMNS_SQL = """
SELECT c.table_schema, c.table_name, c.column_name, c.data_type, c.is_nullable,
       col_description(pc.oid, c.ordinal_position) AS comment,
       EXISTS (
         SELECT 1 FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage k
           ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema
         WHERE tc.constraint_type = 'PRIMARY KEY' AND k.table_schema = c.table_schema
           AND k.table_name = c.table_name AND k.column_name = c.column_name
       ) AS is_pk
FROM information_schema.columns c
JOIN pg_namespace n ON n.nspname = c.table_schema
JOIN pg_class pc ON pc.relname = c.table_name AND pc.relnamespace = n.oid
WHERE c.table_schema = ANY($1::text[])
ORDER BY c.table_schema, c.table_name, c.ordinal_position
"""

_VIEW_DEPS_SQL = """
SELECT view_schema, view_name, table_schema, table_name
FROM information_schema.view_table_usage
WHERE view_schema = ANY($1::text[])
"""

_SCHEMAS_SQL = """
SELECT schema_name FROM information_schema.schemata
WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'public')
  AND schema_name NOT LIKE 'pg_%'
ORDER BY schema_name
"""


async def introspect_postgres(dsn: str, schemas: list[str] | None) -> dict[str, Any]:
    conn = await asyncpg.connect(dsn, timeout=10)
    try:
        if not schemas:
            schemas = [r["schema_name"] for r in await conn.fetch(_SCHEMAS_SQL)]
        tables = await conn.fetch(_TABLES_SQL, schemas)
        columns = await conn.fetch(_COLUMNS_SQL, schemas)
        deps = await conn.fetch(_VIEW_DEPS_SQL, schemas)
    finally:
        await conn.close()
    return {
        "schemas": schemas,
        "tables": [dict(r) for r in tables],
        "columns": [dict(r) for r in columns],
        "view_deps": [dict(r) for r in deps],
    }


def discovered_from_postgres(
    source: str, meta: dict[str, Any], owner_team_id: uuid.UUID, default_tags: list[str]
) -> list[DiscoveredDataset]:
    cols_by_table: dict[tuple[str, str], list[ColumnIn]] = {}
    for c in meta["columns"]:
        pii = detect_pii(c["column_name"])
        cols_by_table.setdefault((c["table_schema"], c["table_name"]), []).append(
            ColumnIn(
                name=c["column_name"],
                data_type=c["data_type"],
                description=c["comment"] or "",
                nullable=c["is_nullable"] == "YES",
                is_primary_key=bool(c["is_pk"]),
                is_pii=pii is not None,
                pii_category=pii,
            )
        )
    ups: dict[tuple[str, str], list[str]] = {}
    for d in meta["view_deps"]:
        ups.setdefault((d["view_schema"], d["view_name"]), []).append(
            f"{source}.{d['table_schema']}.{d['table_name']}"
        )
    out: list[DiscoveredDataset] = []
    for t in meta["tables"]:
        key = (t["table_schema"], t["table_name"])
        is_view = t["table_type"] == "VIEW"
        out.append(
            DiscoveredDataset(
                urn=f"{source}.{t['table_schema']}.{t['table_name']}",
                payload=DatasetCreate(
                    name=t["table_name"],
                    title=humanise(t["table_name"]),
                    description=t["comment"] or "",
                    domain=t["table_schema"],
                    tags=[*default_tags, "ingested"],
                    dataset_type=DatasetType.VIEW if is_view else DatasetType.TABLE,
                    source_system=source,
                    update_frequency=UpdateFrequency.DAILY,
                    owner_team_id=owner_team_id,
                    columns=cols_by_table.get(key, []),
                ),
                upstream_urns=ups.get(key, []),
                row_count=None if is_view else int(t["row_estimate"]),
            )
        )
    return out


# --------------------------------------------------------------------------- manifests


class ManifestColumn(BaseModel):
    name: str
    type: str = "string"
    description: str = ""
    pii: bool | None = None


class ManifestEntry(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    title: str | None = None
    description: str = ""
    domain: str
    owner_team: str
    source_system: str
    schema_name: str | None = Field(default=None, alias="schema")
    tags: list[str] = Field(default_factory=list)
    update_frequency: UpdateFrequency = UpdateFrequency.DAILY
    dataset_type: DatasetType = DatasetType.TABLE
    row_count: int | None = None
    columns: list[ManifestColumn] = Field(default_factory=list)
    upstream: list[str] = Field(default_factory=list)

    @field_validator("tags", "upstream", mode="before")
    @classmethod
    def split_list(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [v.strip() for v in re.split(r"[;|]", value) if v.strip()]
        return value

    @field_validator("columns", mode="before")
    @classmethod
    def parse_columns(cls, value: Any) -> Any:
        # CSV form: "id:bigint;email:text"
        if isinstance(value, str):
            cols = []
            for part in value.split(";"):
                if not part.strip():
                    continue
                name, _, typ = part.partition(":")
                cols.append({"name": name.strip(), "type": (typ or "string").strip()})
            return cols
        return value

    @property
    def urn(self) -> str:
        middle = f".{self.schema_name}" if self.schema_name else ""
        return f"{self.source_system}{middle}.{self.name}".lower()


def parse_manifest(content: str, fmt: str) -> list[dict[str, Any]]:
    if fmt == "json":
        data = json.loads(content)
        rows = data.get("datasets", []) if isinstance(data, dict) else data
        if not isinstance(rows, list):
            raise ValueError("Manifest must be a list or an object with a 'datasets' list")
        return rows
    if fmt == "csv":
        return list(csv.DictReader(io.StringIO(content)))
    raise ValueError(f"Unsupported manifest format '{fmt}'")


# --------------------------------------------------------------------------- job runner

ProgressHook = Callable[[], Awaitable[None]]


async def _run_postgres(ctx: JobContext) -> None:
    params = ctx.job.params
    dsn = get_settings().ingestion_source_map.get(ctx.job.source_name)
    if dsn is None:
        raise ValueError(f"Unknown source '{ctx.job.source_name}'")
    ctx.log("info", f"Connecting to source '{ctx.job.source_name}'")
    meta = await introspect_postgres(dsn, params.get("schemas") or None)
    ctx.log(
        "info",
        f"Discovered {len(meta['tables'])} tables/views in schemas {', '.join(meta['schemas'])}",
    )
    items = discovered_from_postgres(
        ctx.job.source_name, meta, uuid.UUID(params["owner_team_id"]), params.get("tags", [])
    )
    await _process_items(ctx, items)


async def _run_manifest(ctx: JobContext) -> None:
    params = ctx.job.params
    rows = parse_manifest(params["content"], params["format"])
    ctx.log("info", f"Manifest contains {len(rows)} entries")
    teams = {t.slug: t.id for t in (await ctx.session.scalars(select(Team))).all()}
    items: list[DiscoveredDataset] = []
    for n, raw in enumerate(rows, start=1):
        try:
            entry = ManifestEntry.model_validate(raw)
            if entry.owner_team not in teams:
                raise ValueError(f"unknown owner_team '{entry.owner_team}'")
            items.append(
                DiscoveredDataset(
                    urn=entry.urn,
                    payload=DatasetCreate(
                        name=entry.name,
                        title=entry.title or humanise(entry.name),
                        description=entry.description,
                        domain=entry.domain,
                        tags=entry.tags,
                        dataset_type=entry.dataset_type,
                        source_system=entry.source_system,
                        update_frequency=entry.update_frequency,
                        owner_team_id=teams[entry.owner_team],
                        columns=[
                            ColumnIn(
                                name=c.name,
                                data_type=c.type,
                                description=c.description,
                                is_pii=c.pii
                                if c.pii is not None
                                else detect_pii(c.name) is not None,
                                pii_category=detect_pii(c.name) if c.pii is not False else None,
                            )
                            for c in entry.columns
                        ],
                    ),
                    upstream_urns=entry.upstream,
                    row_count=entry.row_count,
                )
            )
        except (ValidationError, ValueError) as exc:
            ctx.stats["failed"] += 1
            msg = exc.errors()[0]["msg"] if isinstance(exc, ValidationError) else str(exc)
            ctx.log("error", f"Row {n}: {msg}", row=n)
    await _process_items(ctx, items)


async def _process_items(ctx: JobContext, items: list[DiscoveredDataset]) -> None:
    ctx.job.total = len(items)
    await ctx.checkpoint()
    for n, item in enumerate(items, start=1):
        try:
            async with ctx.session.begin_nested():
                await upsert_discovered(ctx, item)
        except Exception as exc:
            ctx.stats["failed"] += 1
            ctx.log("error", f"{item.urn}: {exc}")
        ctx.job.progress = n
        if n % 5 == 0 or n == len(items):
            await ctx.checkpoint()
    await link_upstreams(ctx, items)
    await ctx.checkpoint()


async def run_job(sessionmaker: async_sessionmaker[AsyncSession], job_id: uuid.UUID) -> JobStatus:
    async with sessionmaker() as session:
        job = await session.get(IngestionJob, job_id)
        if job is None:
            raise ValueError(f"Job {job_id} not found")
        if job.status not in (JobStatus.QUEUED, JobStatus.FAILED):
            return job.status
        actor = await session.get(User, job.created_by_id) if job.created_by_id else None
        ctx = JobContext(session=session, job=job, actor=actor)
        job.status = JobStatus.RUNNING
        job.started_at = datetime.now(UTC)
        job.error = None
        ctx.log("info", f"Job started ({job.kind.value})")
        await session.commit()
        try:
            if job.kind == JobKind.POSTGRES:
                await _run_postgres(ctx)
            elif job.kind == JobKind.MANIFEST:
                await _run_manifest(ctx)
            else:
                raise ValueError(f"Unsupported job kind {job.kind}")
        except Exception as exc:
            await session.rollback()
            job = await session.get(IngestionJob, job_id)
            assert job is not None
            ctx.job = job
            job.status = JobStatus.FAILED
            job.error = str(exc)[:2000]
            job.finished_at = datetime.now(UTC)
            ctx.log("error", f"Job failed: {exc}")
            await ctx.checkpoint()
            log.warning("ingestion.failed", job_id=str(job_id), error=str(exc))
            return JobStatus.FAILED
        job.status = JobStatus.SUCCEEDED
        job.finished_at = datetime.now(UTC)
        s = ctx.stats
        ctx.log(
            "info",
            f"Done: {s['created']} created, {s['updated']} updated, {s['unchanged']} unchanged, "
            f"{s['failed']} failed, {s['edges']} lineage edges",
        )
        await ctx.checkpoint()
        return JobStatus.SUCCEEDED
