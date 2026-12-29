from typing import Any

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, SearchOutbox
from app.models.enums import Role
from tests.conftest import TeamFactory, UserFactory, auth


def payload(team_id: str, name: str = "orders", **extra: Any) -> dict[str, Any]:
    return {
        "name": name,
        "title": "Orders",
        "description": "# Orders\nOne row per order.",
        "domain": "Sales",
        "owner_team_id": team_id,
        "source_system": "warehouse",
        "tags": ["Core Model", "gold"],
        "update_frequency": "hourly",
        "columns": [
            {"name": "order_id", "data_type": "bigint", "is_primary_key": True, "nullable": False},
            {"name": "email", "data_type": "text", "is_pii": True},
        ],
        **extra,
    }


async def test_steward_registers_dataset_for_own_team(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory, session: AsyncSession
) -> None:
    team = await make_team("commerce")
    steward = await make_user(Role.STEWARD, team)
    res = await client.post("/api/datasets", json=payload(str(team.id)), headers=auth(steward))
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["urn"] == "warehouse.orders"
    assert body["domain"] == "sales"  # normalised
    assert body["tags"] == ["core-model", "gold"]
    assert body["has_pii"] is True
    assert body["columns"][1]["pii_category"] == "personal"  # defaulted
    assert body["version"] == 1
    assert body["permissions"] == {"can_edit": True, "can_certify": True, "can_delete": False}

    # Version, audit entry and outbox row are written in the same transaction.
    outbox = (await session.scalars(select(SearchOutbox))).all()
    assert [str(o.dataset_id) for o in outbox] == [body["id"]]
    audit = await session.scalar(select(AuditLog).where(AuditLog.action == "dataset.create"))
    assert audit is not None and audit.actor_id == steward.id


async def test_create_permissions_and_validation(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory
) -> None:
    team, other = await make_team(), await make_team()
    viewer = await make_user(Role.VIEWER, team)
    steward = await make_user(Role.STEWARD, team)
    admin = await make_user(Role.ADMIN)

    assert (
        await client.post("/api/datasets", json=payload(str(team.id)), headers=auth(viewer))
    ).status_code == 403
    res = await client.post("/api/datasets", json=payload(str(other.id)), headers=auth(steward))
    assert res.status_code == 403
    assert (
        await client.post("/api/datasets", json=payload(str(other.id)), headers=auth(admin))
    ).status_code == 201
    # Duplicate URN
    dup = await client.post("/api/datasets", json=payload(str(other.id)), headers=auth(admin))
    assert dup.status_code == 409
    assert dup.json()["error"]["urn"] == "warehouse.orders"
    # Invalid identifier / tag
    bad = await client.post(
        "/api/datasets", json=payload(str(team.id), name="has space"), headers=auth(admin)
    )
    assert bad.status_code == 422
    bad_tag = await client.post(
        "/api/datasets", json=payload(str(team.id), name="x", tags=["!!"]), headers=auth(admin)
    )
    assert bad_tag.status_code == 422


async def test_update_records_field_level_history_with_optimistic_locking(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory
) -> None:
    team = await make_team()
    steward = await make_user(Role.STEWARD, team)
    created = (
        await client.post("/api/datasets", json=payload(str(team.id)), headers=auth(steward))
    ).json()
    ds_id = created["id"]

    columns = created["columns"]
    columns[1]["description"] = "Customer contact email"
    columns.append({"name": "total", "data_type": "numeric(12,2)"})
    res = await client.patch(
        f"/api/datasets/{ds_id}",
        json={"expected_version": 1, "title": "Orders (fact)", "columns": columns},
        headers=auth(steward),
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == 2

    stale = await client.patch(
        f"/api/datasets/{ds_id}", json={"expected_version": 1, "title": "x"}, headers=auth(steward)
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["current_version"] == 2

    # A no-op update does not bump the version.
    noop = await client.patch(
        f"/api/datasets/{ds_id}",
        json={"expected_version": 2, "title": "Orders (fact)"},
        headers=auth(steward),
    )
    assert noop.json()["version"] == 2

    history = (await client.get(f"/api/datasets/{ds_id}/history", headers=auth(steward))).json()
    assert history["total"] == 2
    latest = history["items"][0]
    assert latest["version"] == 2
    assert latest["changed_by"]["id"] == str(steward.id)
    fields = {c["field"] for c in latest["changes"]}
    assert fields == {"title", "columns.total", "columns.email.description"}
    snap = (await client.get(f"/api/datasets/{ds_id}/history/1", headers=auth(steward))).json()
    assert snap["snapshot"]["title"] == "Orders"


async def test_only_owning_team_or_admin_can_edit(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory, make_dataset: Any
) -> None:
    team, other = await make_team(), await make_team()
    ds = await make_dataset(team)
    outsider = await make_user(Role.STEWARD, other)
    admin = await make_user(Role.ADMIN)
    body = {"expected_version": 1, "description": "hijack"}
    res = await client.patch(f"/api/datasets/{ds.id}", json=body, headers=auth(outsider))
    assert res.status_code == 403
    detail = (await client.get(f"/api/datasets/{ds.id}", headers=auth(outsider))).json()
    assert detail["permissions"]["can_edit"] is False
    assert (
        await client.patch(f"/api/datasets/{ds.id}", json=body, headers=auth(admin))
    ).status_code == 200


async def test_ownership_transfer_is_admin_only(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory, make_dataset: Any
) -> None:
    team, other = await make_team(), await make_team()
    ds = await make_dataset(team)
    steward = await make_user(Role.STEWARD, team)
    admin = await make_user(Role.ADMIN)
    body = {"expected_version": 1, "owner_team_id": str(other.id)}
    assert (
        await client.patch(f"/api/datasets/{ds.id}", json=body, headers=auth(steward))
    ).status_code == 403
    res = await client.patch(f"/api/datasets/{ds.id}", json=body, headers=auth(admin))
    assert res.json()["owner_team"]["id"] == str(other.id)
    history = (await client.get(f"/api/datasets/{ds.id}/history", headers=auth(admin))).json()
    change = history["items"][0]["changes"][0]
    assert change == {"field": "owner_team", "old": team.slug, "new": other.slug}


async def test_certification_flow(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory, make_dataset: Any
) -> None:
    team = await make_team()
    ds = await make_dataset(team)
    steward = await make_user(Role.STEWARD, team)
    viewer = await make_user(Role.VIEWER, team)
    url = f"/api/datasets/{ds.id}/certification"
    assert (
        await client.post(url, json={"certified": True}, headers=auth(viewer))
    ).status_code == 403
    res = await client.post(
        url, json={"certified": True, "note": "Checklist complete"}, headers=auth(steward)
    )
    body = res.json()
    assert body["certified"] is True
    assert body["certified_by"]["id"] == str(steward.id)
    history = (await client.get(f"/api/datasets/{ds.id}/history", headers=auth(viewer))).json()
    assert history["items"][0]["change_type"] == "certify"
    assert history["items"][0]["summary"] == "Certified"


async def test_delete_is_admin_only(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    team = await make_team()
    ds = await make_dataset(team)
    steward = await make_user(Role.STEWARD, team)
    admin = await make_user(Role.ADMIN)
    assert (await client.delete(f"/api/datasets/{ds.id}", headers=auth(steward))).status_code == 403
    assert (await client.delete(f"/api/datasets/{ds.id}", headers=auth(admin))).status_code == 204
    assert (await client.get(f"/api/datasets/{ds.id}", headers=auth(admin))).status_code == 404
    ops = [
        o.op for o in (await session.scalars(select(SearchOutbox).order_by(SearchOutbox.id))).all()
    ]
    assert ops[-1] == "delete"


async def test_list_filters_and_pagination(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory, make_dataset: Any
) -> None:
    team, other = await make_team("alpha"), await make_team("beta")
    for i in range(3):
        await make_dataset(team, name=f"alpha_{i}", domain="sales")
    await make_dataset(other, name="beta_0", domain="finance")
    viewer = await make_user()
    page = (await client.get("/api/datasets?size=2", headers=auth(viewer))).json()
    assert page["total"] == 4 and len(page["items"]) == 2
    by_domain = (await client.get("/api/datasets?domain=finance", headers=auth(viewer))).json()
    assert [d["name"] for d in by_domain["items"]] == ["beta_0"]
    by_owner = (
        await client.get("/api/datasets?owner=alpha&q=alpha_1", headers=auth(viewer))
    ).json()
    assert [d["name"] for d in by_owner["items"]] == ["alpha_1"]
    domains = (await client.get("/api/domains", headers=auth(viewer))).json()
    assert {d["domain"]: d["datasets"] for d in domains} == {"sales": 3, "finance": 1}
    overview = (await client.get("/api/stats/overview", headers=auth(viewer))).json()
    assert overview["datasets"] == 4
    assert overview["with_pii"] == 4
