import json
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import Dataset, DatasetVersion, IngestionJob, LineageEdge
from app.models.enums import JobKind, JobStatus, Role
from app.services import ingestion
from tests.conftest import (
    PG_AUTH,
    PG_HOST,
    PG_PORT,
    SOURCE_DB,
    TeamFactory,
    UserFactory,
    _ensure_database,
    auth,
)

SOURCE_SQL = """
DROP SCHEMA IF EXISTS shop CASCADE;
CREATE SCHEMA shop;
CREATE TABLE shop.customers (id bigint PRIMARY KEY, email text NOT NULL, country text);
COMMENT ON TABLE shop.customers IS 'Registered customers';
COMMENT ON COLUMN shop.customers.country IS 'ISO country';
CREATE TABLE shop.orders (id bigint PRIMARY KEY, customer_id bigint, total numeric);
CREATE VIEW shop.customer_totals AS
  SELECT c.id, sum(o.total) AS total FROM shop.customers c JOIN shop.orders o ON o.customer_id = c.id GROUP BY 1;
"""


@pytest.fixture
async def source_db() -> AsyncIterator[str]:
    await _ensure_database(SOURCE_DB)
    dsn = f"postgresql://{PG_AUTH}@{PG_HOST}:{PG_PORT}/{SOURCE_DB}"
    conn = await asyncpg.connect(dsn)
    await conn.execute(SOURCE_SQL)
    await conn.close()
    yield dsn


async def make_job(
    session: AsyncSession, kind: JobKind, source: str, params: dict[str, Any], user: Any
) -> IngestionJob:
    job = IngestionJob(
        kind=kind, source_name=source, params=params, created_by_id=user.id, log=[], stats={}
    )
    session.add(job)
    await session.commit()
    return job


async def test_postgres_scan_creates_datasets_columns_and_view_lineage(
    source_db: str,
    session: AsyncSession,
    sessionmaker: async_sessionmaker[AsyncSession],
    make_team: TeamFactory,
    make_user: UserFactory,
) -> None:
    team = await make_team("platform")
    admin = await make_user(Role.ADMIN, team)
    job = await make_job(
        session, JobKind.POSTGRES, "test-source", {"owner_team_id": str(team.id)}, admin
    )

    assert await ingestion.run_job(sessionmaker, job.id) == JobStatus.SUCCEEDED

    await session.refresh(job)
    assert job.progress == job.total == 3
    assert job.stats == {"created": 3, "updated": 0, "unchanged": 0, "failed": 0, "edges": 2}
    datasets = {d.urn: d for d in (await session.scalars(select(Dataset))).all()}
    customers = datasets["test-source.shop.customers"]
    assert customers.description == "Registered customers"
    assert customers.domain == "shop"
    email = next(c for c in customers.columns if c.name == "email")
    assert email.is_pii and not email.nullable
    assert next(c for c in customers.columns if c.name == "country").description == "ISO country"
    view = datasets["test-source.shop.customer_totals"]
    ups = (
        await session.scalars(
            select(LineageEdge.upstream_id).where(LineageEdge.downstream_id == view.id)
        )
    ).all()
    assert set(ups) == {customers.id, datasets["test-source.shop.orders"].id}


async def test_rescan_is_idempotent_and_preserves_human_edits(
    source_db: str,
    session: AsyncSession,
    sessionmaker: async_sessionmaker[AsyncSession],
    make_team: TeamFactory,
    make_user: UserFactory,
) -> None:
    team = await make_team()
    admin = await make_user(Role.ADMIN, team)
    params = {"owner_team_id": str(team.id)}
    await ingestion.run_job(
        sessionmaker, (await make_job(session, JobKind.POSTGRES, "test-source", params, admin)).id
    )

    # A steward documents a column, then the source adds a column.
    orders = await session.scalar(select(Dataset).where(Dataset.urn == "test-source.shop.orders"))
    assert orders is not None
    total = next(c for c in orders.columns if c.name == "total")
    total.description = "Order total incl. tax"
    await session.commit()
    conn = await asyncpg.connect(source_db)
    await conn.execute("ALTER TABLE shop.orders ADD COLUMN currency text")
    await conn.close()

    job2 = await make_job(session, JobKind.POSTGRES, "test-source", params, admin)
    await ingestion.run_job(sessionmaker, job2.id)
    await session.refresh(job2)
    assert (
        job2.stats["updated"] == 1 and job2.stats["unchanged"] == 2 and job2.stats["created"] == 0
    )

    session.expire_all()
    orders = await session.scalar(select(Dataset).where(Dataset.urn == "test-source.shop.orders"))
    assert orders is not None
    assert [c.name for c in orders.columns] == ["id", "customer_id", "total", "currency"]
    assert (
        next(c for c in orders.columns if c.name == "total").description == "Order total incl. tax"
    )
    version = await session.scalar(
        select(DatasetVersion).where(
            DatasetVersion.dataset_id == orders.id, DatasetVersion.change_type == "ingestion"
        )
    )
    assert version is not None
    assert [c["field"] for c in version.changes] == ["columns.currency"]


async def test_unknown_source_fails_job_with_error(
    session: AsyncSession,
    sessionmaker: async_sessionmaker[AsyncSession],
    make_team: TeamFactory,
    make_user: UserFactory,
) -> None:
    team = await make_team()
    admin = await make_user(Role.ADMIN, team)
    job = await make_job(session, JobKind.POSTGRES, "nope", {"owner_team_id": str(team.id)}, admin)
    assert await ingestion.run_job(sessionmaker, job.id) == JobStatus.FAILED
    await session.refresh(job)
    assert job.status == JobStatus.FAILED
    assert "Unknown source" in (job.error or "")
    assert job.log[-1]["level"] == "error"


async def test_manifest_partial_success(
    session: AsyncSession,
    sessionmaker: async_sessionmaker[AsyncSession],
    make_team: TeamFactory,
    make_user: UserFactory,
) -> None:
    await make_team("growth")
    admin = await make_user(Role.ADMIN)
    manifest = [
        {
            "name": "leads",
            "domain": "marketing",
            "owner_team": "growth",
            "source_system": "crm",
            "columns": [{"name": "email", "type": "text"}, {"name": "score", "type": "float"}],
        },
        {
            "name": "lead_scores",
            "domain": "marketing",
            "owner_team": "growth",
            "source_system": "crm",
            "upstream": ["crm.leads"],
        },
        {"name": "bad", "domain": "marketing", "owner_team": "nobody", "source_system": "crm"},
        {"domain": "marketing"},
    ]
    job = await make_job(
        session,
        JobKind.MANIFEST,
        "upload",
        {"format": "json", "content": json.dumps(manifest)},
        admin,
    )
    assert await ingestion.run_job(sessionmaker, job.id) == JobStatus.SUCCEEDED
    await session.refresh(job)
    assert job.stats["created"] == 2 and job.stats["failed"] == 2 and job.stats["edges"] == 1
    errors = [entry["message"] for entry in job.log if entry["level"] == "error"]
    assert any("unknown owner_team" in e for e in errors)
    assert any(e.startswith("Row 4") for e in errors)
    leads = await session.scalar(select(Dataset).where(Dataset.urn == "crm.leads"))
    assert leads is not None and leads.has_pii  # email detected


async def test_job_api_validation_and_permissions(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory
) -> None:
    team, other = await make_team("mine"), await make_team("theirs")
    steward = await make_user(Role.STEWARD, team)
    viewer = await make_user(Role.VIEWER, team)
    sources = (await client.get("/api/ingestion/sources", headers=auth(viewer))).json()
    assert sources == [{"name": "test-source", "kind": "postgres"}]  # no DSN leaked

    body = {"source_name": "test-source", "owner_team_id": str(team.id)}
    assert (
        await client.post("/api/ingestion/jobs/postgres", json=body, headers=auth(viewer))
    ).status_code == 403
    bad_source = {**body, "source_name": "evil"}
    assert (
        await client.post("/api/ingestion/jobs/postgres", json=bad_source, headers=auth(steward))
    ).status_code == 422
    other_team = {**body, "owner_team_id": str(other.id)}
    assert (
        await client.post("/api/ingestion/jobs/postgres", json=other_team, headers=auth(steward))
    ).status_code == 403
    res = await client.post("/api/ingestion/jobs/postgres", json=body, headers=auth(steward))
    assert res.status_code == 202 and res.json()["status"] == "queued"
    again = await client.post("/api/ingestion/jobs/postgres", json=body, headers=auth(steward))
    assert again.status_code == 409  # one scan per source at a time

    csv = b"name,domain,owner_team,source_system\nx,sales,theirs,crm\n"
    up = await client.post(
        "/api/ingestion/jobs/manifest",
        files={"file": ("m.csv", csv, "text/csv")},
        headers=auth(steward),
    )
    assert up.status_code == 403  # manifest targets another team
    garbage = await client.post(
        "/api/ingestion/jobs/manifest",
        files={"file": ("m.json", b"{nope", "application/json")},
        headers=auth(steward),
    )
    assert garbage.status_code == 422
    ok_csv = b"name,domain,owner_team,source_system\nx,sales,mine,crm\n"
    ok = await client.post(
        "/api/ingestion/jobs/manifest",
        files={"file": ("m.csv", ok_csv, "text/csv")},
        headers=auth(steward),
    )
    assert ok.status_code == 202
    detail = ok.json()
    assert detail["kind"] == "manifest" and "content" not in detail["params"]
    listing = (await client.get("/api/ingestion/jobs", headers=auth(viewer))).json()
    assert listing["total"] == 2
