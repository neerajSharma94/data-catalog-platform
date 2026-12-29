"""End-to-end search: Postgres writes -> outbox -> worker drain -> OpenSearch queries."""

from typing import Any

from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.models import SearchOutbox
from app.models.enums import Role
from app.schemas.datasets import ColumnIn
from app.services import search as search_service
from tests.conftest import TeamFactory, UserFactory, auth


async def seed(make_team: TeamFactory, make_dataset: Any) -> dict[str, Any]:
    sales, finance = await make_team("commerce"), await make_team("finance")
    out = {
        "orders": await make_dataset(
            sales,
            "fct_orders",
            title="Orders fact",
            description="Canonical orders table",
            tags=["gold", "orders"],
            domain="sales",
        ),
        "customers": await make_dataset(
            sales,
            "dim_customers",
            title="Customer dimension",
            description="One row per customer",
            tags=["gold"],
            domain="sales",
        ),
        "revenue": await make_dataset(
            finance,
            "fct_revenue",
            title="Recognised revenue",
            description="Revenue by order in USD",
            tags=["sox"],
            domain="finance",
            columns=[ColumnIn(name="order_id", data_type="bigint")],
        ),
    }
    return out


async def test_outbox_drain_indexes_and_marks_rows(
    sessionmaker: async_sessionmaker[AsyncSession],
    opensearch: Any,
    make_team: TeamFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    await seed(make_team, make_dataset)
    processed = await search_service.drain_outbox(sessionmaker, opensearch)
    assert processed == 3
    pending = await session.scalar(
        select(func.count()).select_from(SearchOutbox).where(SearchOutbox.processed_at.is_(None))
    )
    assert pending == 0
    count = await opensearch.count(index=get_settings().datasets_index)
    assert count["count"] == 3
    # Draining again is a no-op.
    assert await search_service.drain_outbox(sessionmaker, opensearch) == 0


async def test_search_typo_tolerance_highlighting_and_facets(
    client: AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    opensearch: Any,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
) -> None:
    await seed(make_team, make_dataset)
    await search_service.drain_outbox(sessionmaker, opensearch)
    viewer = await make_user()

    res = (await client.get("/api/search?q=custmer", headers=auth(viewer))).json()
    assert res["items"][0]["name"] == "dim_customers"
    assert any(
        "<mark>" in frag for frags in res["items"][0]["highlights"].values() for frag in frags
    )

    # Disjunctive facets: filtering on domain=sales keeps the finance count visible.
    res = (await client.get("/api/search?domain=sales", headers=auth(viewer))).json()
    assert res["total"] == 2
    domain_counts = {f["value"]: f["count"] for f in res["facets"]["domain"]}
    assert domain_counts == {"sales": 2, "finance": 1}
    tag_counts = {f["value"]: f["count"] for f in res["facets"]["tags"]}
    assert tag_counts == {"gold": 2, "orders": 1}  # narrowed by the domain filter

    res = (await client.get("/api/search?pii=true&sort=name", headers=auth(viewer))).json()
    assert [h["name"] for h in res["items"]] == ["dim_customers", "fct_orders"]

    res = (
        await client.get("/api/search?q=revenue&type=table&certified=false", headers=auth(viewer))
    ).json()
    assert res["items"][0]["name"] == "fct_revenue"


async def test_suggest_as_you_type(
    client: AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    opensearch: Any,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
) -> None:
    await seed(make_team, make_dataset)
    await search_service.drain_outbox(sessionmaker, opensearch)
    viewer = await make_user()
    res = (await client.get("/api/search/suggest?q=recog", headers=auth(viewer))).json()
    assert res[0]["name"] == "fct_revenue"
    assert res[0]["title_highlight"] == "<mark>Recog</mark>nised revenue"
    assert (await client.get("/api/search/suggest?q=", headers=auth(viewer))).json() == []


async def test_updates_and_deletes_propagate(
    client: AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    opensearch: Any,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
) -> None:
    data = await seed(make_team, make_dataset)
    await search_service.drain_outbox(sessionmaker, opensearch)
    admin = await make_user(Role.ADMIN)
    ds = data["revenue"]
    await client.patch(
        f"/api/datasets/{ds.id}",
        json={"expected_version": 1, "title": "Booked bookings"},
        headers=auth(admin),
    )
    await search_service.drain_outbox(sessionmaker, opensearch)
    res = (await client.get("/api/search?q=bookings", headers=auth(admin))).json()
    assert [h["id"] for h in res["items"]] == [str(ds.id)]

    await client.delete(f"/api/datasets/{ds.id}", headers=auth(admin))
    await search_service.drain_outbox(sessionmaker, opensearch)
    res = (await client.get("/api/search?q=bookings", headers=auth(admin))).json()
    assert res["total"] == 0


async def test_reindex_swaps_alias_without_losing_documents(
    sessionmaker: async_sessionmaker[AsyncSession],
    opensearch: Any,
    make_team: TeamFactory,
    make_dataset: Any,
) -> None:
    await seed(make_team, make_dataset)
    await search_service.drain_outbox(sessionmaker, opensearch)
    alias = get_settings().datasets_index
    before = set((await opensearch.indices.get_alias(name=alias)).keys())

    total = await search_service.reindex_all(sessionmaker, opensearch)

    after = set((await opensearch.indices.get_alias(name=alias)).keys())
    assert total == 3
    assert before.isdisjoint(after) and len(after) == 1
    assert (await opensearch.count(index=alias))["count"] == 3
    assert not await opensearch.indices.exists(index=next(iter(before)))


async def test_failed_indexing_is_retried_then_parked(
    sessionmaker: async_sessionmaker[AsyncSession],
    opensearch: Any,
    make_team: TeamFactory,
    make_dataset: Any,
    session: AsyncSession,
    monkeypatch: Any,
) -> None:
    await seed(make_team, make_dataset)

    async def boom(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("cluster unavailable")

    monkeypatch.setattr(search_service, "async_bulk", boom)
    for _ in range(search_service.MAX_OUTBOX_ATTEMPTS):
        assert await search_service.drain_outbox(sessionmaker, opensearch) == 0
    rows = (await session.scalars(select(SearchOutbox))).all()
    assert all(r.attempts == search_service.MAX_OUTBOX_ATTEMPTS for r in rows)
    assert all(r.processed_at is not None and r.last_error == "cluster unavailable" for r in rows)


async def test_admin_reindex_endpoint_creates_job(
    client: AsyncClient, make_user: UserFactory
) -> None:
    admin = await make_user(Role.ADMIN)
    viewer = await make_user()
    assert (await client.post("/api/admin/reindex", headers=auth(viewer))).status_code == 403
    res = await client.post("/api/admin/reindex", headers=auth(admin))
    assert res.status_code == 202
    assert res.json()["kind"] == "reindex"
    assert res.json()["status"] == "queued"
