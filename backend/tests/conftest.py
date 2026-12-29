"""Test fixtures.

Unit tests need nothing. Integration tests (marked `integration`) run against real
Postgres, OpenSearch and Redis (docker compose locally, service containers in CI).
They use a dedicated `catalog_test` database, a `test-` index prefix and Redis db 15.
"""

import asyncio
import os
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest

PG_HOST = os.environ.get("TEST_PG_HOST", "localhost")
PG_PORT = os.environ.get("TEST_PG_PORT", "5433")
PG_AUTH = os.environ.get("TEST_PG_AUTH", "catalog:catalog")
TEST_DB = "catalog_test"
SOURCE_DB = "ingest_source_test"

os.environ.update(
    {
        "ENVIRONMENT": "test",
        "DATABASE_URL": f"postgresql+asyncpg://{PG_AUTH}@{PG_HOST}:{PG_PORT}/{TEST_DB}",
        "OPENSEARCH_URL": os.environ.get("TEST_OPENSEARCH_URL", "http://localhost:9201"),
        "OPENSEARCH_INDEX_PREFIX": f"test-{uuid.uuid4().hex[:8]}",
        "REDIS_URL": os.environ.get("TEST_REDIS_URL", "redis://localhost:6380/15"),
        "INGESTION_SOURCES": f"test-source=postgresql://{PG_AUTH}@{PG_HOST}:{PG_PORT}/{SOURCE_DB}",
        "JWT_SECRET": "test-secret-that-is-long-enough-for-hs256",
    }
)

import asyncpg  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from asgi_lifespan import LifespanManager  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.core.db import Base, get_sessionmaker  # noqa: E402
from app.core.security import create_access_token, hash_password  # noqa: E402
from app.models import Team, User  # noqa: E402
from app.models.enums import Role  # noqa: E402
from app.schemas.datasets import ColumnIn, DatasetCreate  # noqa: E402
from app.services import datasets as dataset_service  # noqa: E402
from app.services import search as search_service  # noqa: E402

BACKEND_DIR = Path(__file__).resolve().parents[1]
PASSWORD = "correct-horse-battery"


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        if "integration" in str(item.fspath):
            item.add_marker(pytest.mark.integration)


async def _ensure_database(name: str) -> None:
    conn = await asyncpg.connect(f"postgresql://{PG_AUTH}@{PG_HOST}:{PG_PORT}/postgres")
    try:
        exists = await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", name)
        if not exists:
            await conn.execute(f'CREATE DATABASE "{name}"')
    finally:
        await conn.close()


@pytest.fixture(scope="session")
async def database() -> AsyncIterator[None]:
    await _ensure_database(TEST_DB)
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    # Start from a clean slate and exercise the real migrations.
    await asyncio.to_thread(command.downgrade, cfg, "base")
    await asyncio.to_thread(command.upgrade, cfg, "head")
    yield


@pytest.fixture(scope="session")
async def opensearch(database: None) -> AsyncIterator[Any]:
    client = search_service.get_client()
    yield client
    await client.indices.delete(
        index=f"{get_settings().opensearch_index_prefix}-*", ignore_unavailable=True
    )
    await client.close()


@pytest.fixture(scope="session")
async def app_client(opensearch: Any) -> AsyncIterator[AsyncClient]:
    from app.main import create_app

    app = create_app()
    async with LifespanManager(app) as manager:
        transport = ASGITransport(app=manager.app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


@pytest.fixture
async def client(app_client: AsyncClient, clean_db: None) -> AsyncClient:
    app_client.cookies.clear()
    return app_client


@pytest.fixture
def sessionmaker(database: None) -> async_sessionmaker[AsyncSession]:
    return get_sessionmaker()


@pytest.fixture
async def clean_db(database: None, opensearch: Any) -> AsyncIterator[None]:
    yield
    tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
    async with get_sessionmaker()() as session:
        await session.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
        await session.commit()
    alias = get_settings().datasets_index
    await opensearch.indices.delete(index=f"{alias}*", ignore_unavailable=True)
    redis_url = get_settings().redis_url
    import redis.asyncio as aioredis

    r = aioredis.from_url(redis_url)
    await r.flushdb()
    await r.aclose()


@pytest.fixture
async def session(clean_db: None) -> AsyncIterator[AsyncSession]:
    async with get_sessionmaker()() as s:
        yield s


TeamFactory = Callable[..., Awaitable[Team]]
UserFactory = Callable[..., Awaitable[User]]


@pytest.fixture
def make_team(session: AsyncSession) -> TeamFactory:
    async def factory(slug: str | None = None, name: str | None = None) -> Team:
        slug = slug or f"team-{uuid.uuid4().hex[:6]}"
        team = Team(slug=slug, name=name or slug.replace("-", " ").title(), description="")
        session.add(team)
        await session.commit()
        return team

    return factory


@pytest.fixture
def make_user(session: AsyncSession) -> UserFactory:
    async def factory(
        role: Role = Role.VIEWER, team: Team | None = None, email: str | None = None
    ) -> User:
        user = User(
            email=email or f"{role.value}-{uuid.uuid4().hex[:6]}@example.com",
            full_name=f"Test {role.value.title()}",
            hashed_password=hash_password(PASSWORD),
            role=role,
            team_id=team.id if team else None,
        )
        session.add(user)
        await session.commit()
        return user

    return factory


def auth(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.role)}"}


def dataset_payload(team: Team, name: str = "orders", **overrides: Any) -> DatasetCreate:
    data: dict[str, Any] = {
        "name": name,
        "title": name.replace("_", " ").title(),
        "description": f"All about {name}.",
        "domain": "sales",
        "owner_team_id": team.id,
        "source_system": "warehouse",
        "tags": ["core"],
        "columns": [
            ColumnIn(name="id", data_type="bigint", is_primary_key=True, nullable=False),
            ColumnIn(name="customer_email", data_type="text", is_pii=True, pii_category="contact"),
        ],
    }
    data.update(overrides)
    return DatasetCreate(**data)


@pytest.fixture
def make_dataset(session: AsyncSession) -> Callable[..., Awaitable[Any]]:
    async def factory(
        team: Team, name: str = "orders", actor: User | None = None, **overrides: Any
    ) -> Any:
        ds = await dataset_service.create_dataset(
            session, actor, dataset_payload(team, name, **overrides)
        )
        await session.commit()
        return ds

    return factory
