"""Access requests, dashboards, quality checks, saved-search alerts, notifications."""

from datetime import UTC, date, datetime, timedelta
from typing import Any

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import AuditLog, DatasetMetric, Notification
from app.models.enums import Role
from app.services import alerts
from app.services import search as search_service
from tests.conftest import TeamFactory, UserFactory, auth

# ----------------------------------------------------------------------------- access requests


async def test_access_request_approval_workflow(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    team, other = await make_team("owners"), await make_team("others")
    ds = await make_dataset(team, "customers")
    steward = await make_user(Role.STEWARD, team)
    outsider = await make_user(Role.STEWARD, other)
    viewer = await make_user(Role.VIEWER, other)

    res = await client.post(
        f"/api/datasets/{ds.id}/access-requests",
        json={"access_level": "read", "justification": "Need it for churn analysis"},
        headers=auth(viewer),
    )
    assert res.status_code == 201
    req = res.json()
    assert req["status"] == "pending" and req["can_decide"] is False

    dup = await client.post(
        f"/api/datasets/{ds.id}/access-requests",
        json={"access_level": "read", "justification": "Asking again please"},
        headers=auth(viewer),
    )
    assert dup.status_code == 409

    # The owning team's stewards are notified and see it in their inbox; others don't.
    note = await session.scalar(select(Notification).where(Notification.user_id == steward.id))
    assert note is not None and note.kind == "access_request"
    inbox = (await client.get("/api/access-requests?scope=inbox", headers=auth(steward))).json()
    assert [r["id"] for r in inbox["items"]] == [req["id"]] and inbox["items"][0]["can_decide"]
    other_inbox = (
        await client.get("/api/access-requests?scope=inbox", headers=auth(outsider))
    ).json()
    assert other_inbox["total"] == 0
    assert (
        await client.get("/api/access-requests?scope=inbox", headers=auth(viewer))
    ).status_code == 403

    decision = {"approve": True, "note": "Approved for the quarter", "expires_in_days": 30}
    forbidden = await client.post(
        f"/api/access-requests/{req['id']}/decision", json=decision, headers=auth(outsider)
    )
    assert forbidden.status_code == 403
    ok = await client.post(
        f"/api/access-requests/{req['id']}/decision", json=decision, headers=auth(steward)
    )
    body = ok.json()
    assert body["status"] == "approved" and body["decided_by"]["id"] == str(steward.id)
    assert body["expires_at"] is not None
    again = await client.post(
        f"/api/access-requests/{req['id']}/decision", json=decision, headers=auth(steward)
    )
    assert again.status_code == 409

    grants = (await client.get(f"/api/datasets/{ds.id}/access", headers=auth(viewer))).json()
    assert [g["requester"]["id"] for g in grants] == [str(viewer.id)]
    actions = (await session.scalars(select(AuditLog.action).order_by(AuditLog.id))).all()
    assert actions[-2:] == ["access.request", "access.approve"]
    decided = await session.scalar(
        select(Notification).where(
            Notification.user_id == viewer.id, Notification.kind == "access_decision"
        )
    )
    assert decided is not None and "approved" in decided.title

    # With an active grant, re-requesting is rejected.
    again_req = await client.post(
        f"/api/datasets/{ds.id}/access-requests",
        json={"access_level": "read", "justification": "One more time please"},
        headers=auth(viewer),
    )
    assert again_req.status_code == 409


async def test_cannot_approve_own_request_and_cancel(
    client: AsyncClient, make_team: TeamFactory, make_user: UserFactory, make_dataset: Any
) -> None:
    team = await make_team()
    ds = await make_dataset(team)
    steward = await make_user(Role.STEWARD, team)
    viewer = await make_user()
    own = (
        await client.post(
            f"/api/datasets/{ds.id}/access-requests",
            json={"access_level": "write", "justification": "I steward it but need write"},
            headers=auth(steward),
        )
    ).json()
    res = await client.post(
        f"/api/access-requests/{own['id']}/decision", json={"approve": True}, headers=auth(steward)
    )
    assert res.status_code == 403  # separation of duties

    req = (
        await client.post(
            f"/api/datasets/{ds.id}/access-requests",
            json={"justification": "Quick look for a report"},
            headers=auth(viewer),
        )
    ).json()
    assert (
        await client.post(f"/api/access-requests/{req['id']}/cancel", headers=auth(steward))
    ).status_code == 403
    cancelled = await client.post(f"/api/access-requests/{req['id']}/cancel", headers=auth(viewer))
    assert cancelled.json()["status"] == "cancelled"
    short = await client.post(
        f"/api/datasets/{ds.id}/access-requests", json={"justification": "x"}, headers=auth(viewer)
    )
    assert short.status_code == 422


# ----------------------------------------------------------------------------- dashboards


async def test_dashboard_tiles_and_per_user_layouts(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    team = await make_team()
    ds = await make_dataset(team)
    session.add_all(
        [
            DatasetMetric(
                dataset_id=ds.id,
                observed_on=date.today() - timedelta(days=i),
                row_count=100 + i,
                freshness_lag_hours=1.5,
                null_rates={},
            )
            for i in range(5)
        ]
    )
    await session.commit()
    owner, other = await make_user(), await make_user()

    dash = (
        await client.post(
            "/api/dashboards", json={"name": "Ops", "is_shared": True}, headers=auth(owner)
        )
    ).json()
    url = f"/api/dashboards/{dash['id']}"
    chart = {
        "title": "Rows",
        "config": {"kind": "chart", "dataset_ids": [str(ds.id)], "metric": "row_count"},
    }
    dash = (await client.post(f"{url}/tiles", json=chart, headers=auth(owner))).json()
    note = {"title": "Notes", "config": {"kind": "markdown", "body": "**hi**"}, "w": 4, "h": 2}
    dash = (await client.post(f"{url}/tiles", json=note, headers=auth(owner))).json()
    assert [t["tile_type"] for t in dash["tiles"]] == ["chart", "markdown"]
    assert [(i["y"], i["h"]) for i in dash["layout"]["lg"]] == [(0, 4), (4, 2)]  # stacked

    bad = {"title": "x", "config": {"kind": "link", "url": "not a url"}}
    assert (await client.post(f"{url}/tiles", json=bad, headers=auth(owner))).status_code == 422
    assert (await client.post(f"{url}/tiles", json=note, headers=auth(other))).status_code == 403

    # A viewer of a shared dashboard rearranges it for themselves only.
    t1, t2 = (t["id"] for t in dash["tiles"])
    mine = {
        "lg": [{"i": t1, "x": 6, "y": 0, "w": 6, "h": 4}, {"i": t2, "x": 0, "y": 0, "w": 6, "h": 4}]
    }
    res = (await client.put(f"{url}/layout", json=mine, headers=auth(other))).json()
    assert res["has_personal_layout"] is True and res["layout"]["lg"][0]["x"] == 6
    owner_view = (await client.get(url, headers=auth(owner))).json()
    assert owner_view["layout"]["lg"][0]["x"] == 0 and owner_view["has_personal_layout"] is False
    reset = (await client.delete(f"{url}/layout", headers=auth(other))).json()
    assert reset["has_personal_layout"] is False

    # Deleting a tile removes it from the layout.
    dash = (await client.delete(f"{url}/tiles/{t2}", headers=auth(owner))).json()
    assert [i["i"] for i in dash["layout"]["lg"]] == [t1]

    series = (
        await client.get(f"/api/metrics/series?dataset_id={ds.id}&days=30", headers=auth(other))
    ).json()
    assert len(series[0]["points"]) == 5 and series[0]["points"][-1]["value"] == 100

    # Private dashboards are invisible to others.
    await client.patch(url, json={"is_shared": False}, headers=auth(owner))
    assert (await client.get(url, headers=auth(other))).status_code == 404
    assert [
        d["name"] for d in (await client.get("/api/dashboards", headers=auth(other))).json()
    ] == []


# ----------------------------------------------------------------------------- quality


async def test_quality_checks_run_and_roll_up(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
) -> None:
    team = await make_team()
    ds = await make_dataset(team)
    steward = await make_user(Role.STEWARD, team)
    viewer = await make_user()
    ds.last_refreshed_at = datetime.now(UTC) - timedelta(hours=2)
    session.add_all(
        [
            DatasetMetric(
                dataset_id=ds.id,
                observed_on=date.today(),
                row_count=400,
                freshness_lag_hours=2,
                null_rates={"customer_email": 0.3},
            ),
            DatasetMetric(
                dataset_id=ds.id,
                observed_on=date.today() - timedelta(days=1),
                row_count=1000,
                freshness_lag_hours=2,
                null_rates={},
            ),
        ]
    )
    await session.commit()
    url = f"/api/datasets/{ds.id}/quality-checks"
    fresh = {"name": "Fresh", "check_type": "freshness", "threshold": 24}
    assert (await client.post(url, json=fresh, headers=auth(viewer))).status_code == 403
    assert (await client.post(url, json=fresh, headers=auth(steward))).status_code == 201
    vol = {
        "name": "Volume",
        "check_type": "row_count_change",
        "threshold": 25,
        "severity": "critical",
    }
    await client.post(url, json=vol, headers=auth(steward))
    nulls = {
        "name": "Email nulls",
        "check_type": "null_rate",
        "column_name": "customer_email",
        "threshold": 0.05,
    }
    await client.post(url, json=nulls, headers=auth(steward))
    missing_col = {"name": "x", "check_type": "null_rate", "column_name": "nope"}
    assert (await client.post(url, json=missing_col, headers=auth(steward))).status_code == 422
    assert (
        await client.post(url, json={"name": "x", "check_type": "null_rate"}, headers=auth(steward))
    ).status_code == 422

    checks = (await client.post(f"{url}/run", headers=auth(steward))).json()
    status = {c["name"]: c["last_status"] for c in checks}
    assert status == {"Fresh": "pass", "Volume": "fail", "Email nulls": "warn"}
    assert all(len(c["history"]) == 1 for c in checks)

    detail = (await client.get(f"/api/datasets/{ds.id}", headers=auth(viewer))).json()
    assert detail["quality_status"] == "failing"
    alert = await session.scalar(select(Notification).where(Notification.kind == "quality_failure"))
    assert alert is not None and alert.user_id == steward.id

    overview = (await client.get("/api/quality/overview", headers=auth(viewer))).json()
    assert overview["datasets_by_status"]["failing"] == 1
    assert {a["name"] for a in overview["attention"]} == {"Volume", "Email nulls"}
    today = overview["daily_runs"][-1]
    assert today["fail"] + today["warn"] >= 2

    vol_id = next(c["id"] for c in checks if c["name"] == "Volume")
    await client.patch(
        f"/api/quality-checks/{vol_id}", json={"enabled": False}, headers=auth(steward)
    )
    checks = (await client.post(f"{url}/run", headers=auth(steward))).json()
    detail = (await client.get(f"/api/datasets/{ds.id}", headers=auth(viewer))).json()
    assert detail["quality_status"] == "warning"


# ----------------------------------------------------------------------------- saved searches & notifications


async def test_saved_search_alerts_notify_on_new_matches(
    client: AsyncClient,
    make_team: TeamFactory,
    make_user: UserFactory,
    make_dataset: Any,
    session: AsyncSession,
    sessionmaker: async_sessionmaker[AsyncSession],
    opensearch: Any,
) -> None:
    team = await make_team()
    viewer = await make_user()
    saved = (
        await client.post(
            "/api/saved-searches",
            json={
                "name": "Revenue stuff",
                "query": "revenue",
                "filters": {"domain": ["finance"]},
                "alert_enabled": True,
            },
            headers=auth(viewer),
        )
    ).json()
    assert saved["link"] == "/search?q=revenue&domain=finance"
    bad = await client.post(
        "/api/saved-searches", json={"name": "x", "filters": {"nope": ["1"]}}, headers=auth(viewer)
    )
    assert bad.status_code == 422

    await make_dataset(team, "fct_revenue", title="Revenue fact", domain="finance")
    await make_dataset(
        team, "revenue_by_region", title="Revenue by region", domain="sales"
    )  # wrong domain
    await search_service.drain_outbox(sessionmaker, opensearch)

    created = await alerts.evaluate_saved_searches(session, opensearch)
    await session.commit()
    assert created == 1
    notes = (await client.get("/api/notifications", headers=auth(viewer))).json()
    assert len(notes) == 1
    assert notes[0]["title"] == "1 new or updated match for “Revenue stuff”"
    assert notes[0]["body"] == "Revenue fact"
    assert (await client.get("/api/notifications/unread-count", headers=auth(viewer))).json() == {
        "count": 1
    }

    # Nothing new since the last check -> no further notification.
    assert await alerts.evaluate_saved_searches(session, opensearch) == 0

    assert (
        await client.post(f"/api/notifications/{notes[0]['id']}/read", headers=auth(viewer))
    ).status_code == 204
    assert (await client.get("/api/notifications/unread-count", headers=auth(viewer))).json() == {
        "count": 0
    }
    other = await make_user()
    assert (
        await client.post(f"/api/notifications/{notes[0]['id']}/read", headers=auth(other))
    ).status_code == 404
    assert (
        await client.delete(f"/api/saved-searches/{saved['id']}", headers=auth(other))
    ).status_code == 404
    assert (
        await client.delete(f"/api/saved-searches/{saved['id']}", headers=auth(viewer))
    ).status_code == 204
