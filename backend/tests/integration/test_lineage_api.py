from typing import Any

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Dashboard, DashboardTile
from app.models.enums import Role, TileType
from app.schemas.datasets import ColumnIn
from app.services import lineage as lineage_service
from tests.conftest import TeamFactory, UserFactory, auth

COLS = [
    ColumnIn(name="customer_id", data_type="bigint"),
    ColumnIn(name="amount", data_type="numeric"),
]


async def chain(make_team: TeamFactory, make_dataset: Any, session: AsyncSession) -> dict[str, Any]:
    """raw -> stg -> fct -> {mart, model};  other -> fct;  island (no edges)."""
    team = await make_team("core")
    names = ["raw", "stg", "fct", "mart", "model", "other", "island"]
    ds = {n: await make_dataset(team, n, columns=COLS) for n in names}
    edges = [("raw", "stg"), ("stg", "fct"), ("fct", "mart"), ("fct", "model"), ("other", "fct")]
    for up, down in edges:
        await lineage_service.add_edge(
            session,
            ds[up].id,
            ds[down].id,
            "dbt",
            None,
            [("customer_id", "customer_id", ""), ("amount", "amount", "sum")]
            if up != "other"
            else [],
        )
    await session.commit()
    ds["team"] = team
    return ds


async def test_lineage_graph_depths(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    ds = await chain(make_team, make_dataset, session)
    viewer = await make_user()
    res = (await client.get(f"/api/datasets/{ds['fct'].id}/lineage", headers=auth(viewer))).json()
    depth = {n["name"]: n["depth"] for n in res["nodes"]}
    assert depth == {"raw": -2, "stg": -1, "other": -1, "fct": 0, "mart": 1, "model": 1}
    assert len(res["edges"]) == 5
    counts = {n["name"]: (n["upstream_count"], n["downstream_count"]) for n in res["nodes"]}
    assert counts["fct"] == (2, 2)
    edge = next(
        e
        for e in res["edges"]
        if e["target"] == str(ds["fct"].id) and e["source"] == str(ds["stg"].id)
    )
    assert {m["target_column"] for m in edge["column_mappings"]} == {"customer_id", "amount"}

    shallow = (
        await client.get(
            f"/api/datasets/{ds['fct'].id}/lineage?upstream_depth=1&downstream_depth=0",
            headers=auth(viewer),
        )
    ).json()
    assert {n["name"] for n in shallow["nodes"]} == {"fct", "stg", "other"}

    island = (
        await client.get(f"/api/datasets/{ds['island'].id}/lineage", headers=auth(viewer))
    ).json()
    assert [n["name"] for n in island["nodes"]] == ["island"] and island["edges"] == []


async def test_impact_analysis_includes_teams_and_dashboards(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    ds = await chain(make_team, make_dataset, session)
    viewer = await make_user()
    session.add(
        Dashboard(
            owner_id=viewer.id,
            name="Exec",
            layout={},
            tiles=[
                DashboardTile(
                    tile_type=TileType.CHART,
                    title="t",
                    config={"kind": "chart", "dataset_ids": [str(ds["mart"].id)]},
                )
            ],
        )
    )
    await session.commit()
    res = (await client.get(f"/api/datasets/{ds['raw'].id}/impact", headers=auth(viewer))).json()
    assert res["total"] == 4
    assert res["max_depth"] == 3
    assert [(d["title"], d["depth"]) for d in res["datasets"]][:2] == [("Stg", 1), ("Fct", 2)]
    assert res["teams"] == [{"team": "Core", "count": 4}]
    assert [d["name"] for d in res["dashboards"]] == ["Exec"]


async def test_column_level_impact_follows_column_mappings(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    ds = await chain(make_team, make_dataset, session)
    viewer = await make_user()
    res = (
        await client.get(f"/api/datasets/{ds['raw'].id}/impact?column=amount", headers=auth(viewer))
    ).json()
    assert {d["title"]: d["columns"] for d in res["datasets"]} == {
        "Stg": ["amount"],
        "Fct": ["amount"],
        "Mart": ["amount"],
        "Model": ["amount"],
    }
    # `other` feeds fct without column mappings, so its columns impact nothing.
    res = (
        await client.get(
            f"/api/datasets/{ds['other'].id}/impact?column=amount", headers=auth(viewer)
        )
    ).json()
    assert res["total"] == 0


async def test_edge_creation_rules(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    ds = await chain(make_team, make_dataset, session)
    steward = await make_user(Role.STEWARD, ds["team"])
    outsider = await make_user(Role.STEWARD, await make_team())

    def body(up: str, down: str) -> dict[str, Any]:
        return {
            "upstream_id": str(ds[up].id),
            "downstream_id": str(ds[down].id),
            "transformation": "manual",
        }

    cycle = await client.post("/api/lineage/edges", json=body("mart", "raw"), headers=auth(steward))
    assert cycle.status_code == 409 and "cycle" in cycle.json()["error"]["message"]
    dup = await client.post("/api/lineage/edges", json=body("raw", "stg"), headers=auth(steward))
    assert dup.status_code == 409
    self_loop = await client.post(
        "/api/lineage/edges", json=body("raw", "raw"), headers=auth(steward)
    )
    assert self_loop.status_code == 409
    forbidden = await client.post(
        "/api/lineage/edges", json=body("island", "mart"), headers=auth(outsider)
    )
    assert forbidden.status_code == 403

    created = await client.post(
        "/api/lineage/edges", json=body("island", "mart"), headers=auth(steward)
    )
    assert created.status_code == 201
    edge_id = created.json()["id"]
    impact = (
        await client.get(f"/api/datasets/{ds['island'].id}/impact", headers=auth(steward))
    ).json()
    assert impact["total"] == 1
    assert (
        await client.delete(f"/api/lineage/edges/{edge_id}", headers=auth(steward))
    ).status_code == 204


async def test_traversal_survives_cycles_in_existing_data(
    make_team: TeamFactory, make_dataset: Any, session: AsyncSession
) -> None:
    """Even if a cycle slipped into the table (e.g. bulk import), traversal terminates."""
    from app.models import LineageEdge

    team = await make_team()
    a, b, c = [await make_dataset(team, n) for n in "abc"]
    session.add_all(
        [
            LineageEdge(upstream_id=a.id, downstream_id=b.id),
            LineageEdge(upstream_id=b.id, downstream_id=c.id),
            LineageEdge(upstream_id=c.id, downstream_id=a.id),
        ]
    )
    await session.commit()
    down = await lineage_service.traverse(session, a.id, "down", 10)
    assert down == {b.id: 1, c.id: 2}
