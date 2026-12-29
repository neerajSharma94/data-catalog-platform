"""The ORM models and the Alembic migration history must describe the same schema."""

from typing import Any

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.db import Base, get_engine


async def test_models_match_migrations(database: None) -> None:
    def diff(sync_conn: Any) -> list[Any]:
        ctx = MigrationContext.configure(sync_conn)
        return list(compare_metadata(ctx, Base.metadata))

    conn: AsyncConnection
    async with get_engine().connect() as conn:
        changes = await conn.run_sync(diff)
    assert changes == [], (
        f"Models drifted from migrations; run `alembic revision --autogenerate`: {changes}"
    )


async def test_health_endpoints(app_client: Any) -> None:
    assert (await app_client.get("/api/healthz")).json() == {"status": "ok"}
    ready = (await app_client.get("/api/readyz")).json()
    assert ready["checks"] == {"postgres": "ok", "opensearch": "ok", "redis": "ok"}
