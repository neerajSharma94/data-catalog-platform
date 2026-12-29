import uuid
from datetime import date, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Response
from sqlalchemy import func, or_, select

from app.core.deps import CurrentUser, SessionDep
from app.core.errors import NotFoundError, PermissionDeniedError
from app.models import Dashboard, DashboardTile, DashboardUserLayout, Dataset, DatasetMetric, User
from app.models.enums import TileType
from app.schemas.common import UserRef
from app.schemas.dashboards import (
    DashboardCreate,
    DashboardOut,
    DashboardSummary,
    DashboardUpdate,
    LayoutItem,
    Layouts,
    MetricSeries,
    SeriesPoint,
    TileCreate,
    TileOut,
    TileUpdate,
)
from app.services.permissions import is_admin

router = APIRouter(tags=["dashboards"])

GRID_COLUMNS = 12


async def _get_visible(session: SessionDep, dashboard_id: uuid.UUID, user: User) -> Dashboard:
    dash = await session.get(Dashboard, dashboard_id)
    if dash is None or (dash.owner_id != user.id and not dash.is_shared and not is_admin(user)):
        raise NotFoundError("Dashboard not found")
    return dash


def _ensure_owner(dash: Dashboard, user: User) -> None:
    if dash.owner_id != user.id and not is_admin(user):
        raise PermissionDeniedError("Only the owner can change this dashboard")


def _summary(dash: Dashboard, user: User, tile_count: int) -> DashboardSummary:
    return DashboardSummary(
        id=dash.id,
        name=dash.name,
        description=dash.description,
        is_shared=dash.is_shared,
        owner=UserRef.model_validate(dash.owner),
        tile_count=tile_count,
        updated_at=dash.updated_at,
        is_owner=dash.owner_id == user.id,
    )


def _reconcile(layout: Layouts, tiles: list[DashboardTile]) -> Layouts:
    """Drop layout items for deleted tiles and place any tile missing from the layout."""
    tile_ids = {str(t.id) for t in tiles}
    items = [it for it in layout.lg if it.i in tile_ids]
    placed = {it.i for it in items}
    bottom = max((it.y + it.h for it in items), default=0)
    for t in tiles:
        if str(t.id) not in placed:
            items.append(LayoutItem(i=str(t.id), x=0, y=bottom, w=6, h=4))
            bottom += 4
    return Layouts(lg=items)


async def _out(session: SessionDep, dash: Dashboard, user: User) -> DashboardOut:
    personal = await session.get(DashboardUserLayout, (dash.id, user.id))
    raw = personal.layout if personal is not None else dash.layout
    layout = _reconcile(Layouts.model_validate(raw or {}), dash.tiles)
    summary = _summary(dash, user, len(dash.tiles))
    return DashboardOut(
        **summary.model_dump(),
        tiles=[TileOut.model_validate(t) for t in dash.tiles],
        layout=layout,
        has_personal_layout=personal is not None,
        can_edit=dash.owner_id == user.id or is_admin(user),
    )


@router.get("/dashboards")
async def list_dashboards(session: SessionDep, user: CurrentUser) -> list[DashboardSummary]:
    tile_count = (
        select(func.count(DashboardTile.id))
        .where(DashboardTile.dashboard_id == Dashboard.id)
        .correlate(Dashboard)
        .scalar_subquery()
    )
    rows = await session.execute(
        select(Dashboard, tile_count)
        .where(or_(Dashboard.owner_id == user.id, Dashboard.is_shared.is_(True)))
        .order_by(Dashboard.updated_at.desc())
    )
    return [_summary(d, user, n) for d, n in rows.unique()]


@router.post("/dashboards", status_code=201)
async def create_dashboard(
    body: DashboardCreate, session: SessionDep, user: CurrentUser
) -> DashboardOut:
    dash = Dashboard(owner_id=user.id, layout={"lg": []}, tiles=[], **body.model_dump())
    session.add(dash)
    await session.commit()
    await session.refresh(dash)
    return await _out(session, dash, user)


@router.get("/dashboards/{dashboard_id}")
async def get_dashboard(
    dashboard_id: uuid.UUID, session: SessionDep, user: CurrentUser
) -> DashboardOut:
    return await _out(session, await _get_visible(session, dashboard_id, user), user)


@router.patch("/dashboards/{dashboard_id}")
async def update_dashboard(
    dashboard_id: uuid.UUID, body: DashboardUpdate, session: SessionDep, user: CurrentUser
) -> DashboardOut:
    dash = await _get_visible(session, dashboard_id, user)
    _ensure_owner(dash, user)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(dash, k, v)
    await session.commit()
    await session.refresh(dash)
    return await _out(session, dash, user)


@router.delete("/dashboards/{dashboard_id}", status_code=204)
async def delete_dashboard(
    dashboard_id: uuid.UUID, session: SessionDep, user: CurrentUser
) -> Response:
    dash = await _get_visible(session, dashboard_id, user)
    _ensure_owner(dash, user)
    await session.delete(dash)
    await session.commit()
    return Response(status_code=204)


@router.put("/dashboards/{dashboard_id}/layout")
async def save_layout(
    dashboard_id: uuid.UUID, body: Layouts, session: SessionDep, user: CurrentUser
) -> DashboardOut:
    """Owners update the default layout; anyone else viewing a shared dashboard saves a
    personal layout that only they see."""
    dash = await _get_visible(session, dashboard_id, user)
    clean = _reconcile(body, dash.tiles).model_dump(exclude_none=True)
    if dash.owner_id == user.id:
        dash.layout = clean
    else:
        personal = await session.get(DashboardUserLayout, (dash.id, user.id))
        if personal is None:
            session.add(DashboardUserLayout(dashboard_id=dash.id, user_id=user.id, layout=clean))
        else:
            personal.layout = clean
    await session.commit()
    await session.refresh(dash)
    return await _out(session, dash, user)


@router.delete("/dashboards/{dashboard_id}/layout")
async def reset_layout(
    dashboard_id: uuid.UUID, session: SessionDep, user: CurrentUser
) -> DashboardOut:
    dash = await _get_visible(session, dashboard_id, user)
    personal = await session.get(DashboardUserLayout, (dash.id, user.id))
    if personal is not None:
        await session.delete(personal)
        await session.commit()
    return await _out(session, dash, user)


@router.post("/dashboards/{dashboard_id}/tiles", status_code=201)
async def add_tile(
    dashboard_id: uuid.UUID, body: TileCreate, session: SessionDep, user: CurrentUser
) -> DashboardOut:
    dash = await _get_visible(session, dashboard_id, user)
    _ensure_owner(dash, user)
    tile = DashboardTile(
        id=uuid.uuid4(),
        dashboard_id=dash.id,
        tile_type=TileType(body.config.kind),
        title=body.title,
        config=body.config.model_dump(mode="json"),
    )
    session.add(tile)
    layout = Layouts.model_validate(dash.layout or {})
    bottom = max((it.y + it.h for it in layout.lg), default=0)
    layout.lg.append(LayoutItem(i=str(tile.id), x=0, y=bottom, w=body.w, h=body.h))
    dash.layout = layout.model_dump(exclude_none=True)
    await session.commit()
    await session.refresh(dash)
    return await _out(session, dash, user)


@router.patch("/dashboards/{dashboard_id}/tiles/{tile_id}")
async def update_tile(
    dashboard_id: uuid.UUID,
    tile_id: uuid.UUID,
    body: TileUpdate,
    session: SessionDep,
    user: CurrentUser,
) -> DashboardOut:
    dash = await _get_visible(session, dashboard_id, user)
    _ensure_owner(dash, user)
    tile = await session.get(DashboardTile, tile_id)
    if tile is None or tile.dashboard_id != dash.id:
        raise NotFoundError("Tile not found")
    if body.title is not None:
        tile.title = body.title
    if body.config is not None:
        tile.tile_type = TileType(body.config.kind)
        tile.config = body.config.model_dump(mode="json")
    await session.commit()
    await session.refresh(dash)
    return await _out(session, dash, user)


@router.delete("/dashboards/{dashboard_id}/tiles/{tile_id}")
async def delete_tile(
    dashboard_id: uuid.UUID, tile_id: uuid.UUID, session: SessionDep, user: CurrentUser
) -> DashboardOut:
    dash = await _get_visible(session, dashboard_id, user)
    _ensure_owner(dash, user)
    tile = await session.get(DashboardTile, tile_id)
    if tile is None or tile.dashboard_id != dash.id:
        raise NotFoundError("Tile not found")
    await session.delete(tile)
    await session.commit()
    await session.refresh(dash)
    return await _out(session, dash, user)


@router.get("/metrics/series")
async def metric_series(
    session: SessionDep,
    _: CurrentUser,
    dataset_id: Annotated[list[uuid.UUID], Query(min_length=1, max_length=5)],
    metric: Literal["row_count", "freshness_lag_hours"] = "row_count",
    days: Annotated[int, Query(ge=1, le=365)] = 30,
) -> list[MetricSeries]:
    since = date.today() - timedelta(days=days)
    datasets = {
        d.id: d
        for d in (await session.scalars(select(Dataset).where(Dataset.id.in_(dataset_id)))).all()
    }
    column = DatasetMetric.row_count if metric == "row_count" else DatasetMetric.freshness_lag_hours
    rows = await session.execute(
        select(DatasetMetric.dataset_id, DatasetMetric.observed_on, column)
        .where(DatasetMetric.dataset_id.in_(dataset_id), DatasetMetric.observed_on >= since)
        .order_by(DatasetMetric.observed_on)
    )
    points: dict[uuid.UUID, list[SeriesPoint]] = {i: [] for i in datasets}
    for ds_id, observed_on, value in rows:
        points[ds_id].append(SeriesPoint(date=observed_on.isoformat(), value=float(value)))
    return [
        MetricSeries(dataset_id=i, title=datasets[i].title, urn=datasets[i].urn, points=points[i])
        for i in dataset_id
        if i in datasets
    ]
