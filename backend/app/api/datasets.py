import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, Response
from sqlalchemy import Select, and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.queue import QueueDep
from app.core.deps import AdminUser, CurrentUser, SessionDep, StewardUser
from app.core.errors import NotFoundError, PermissionDeniedError
from app.models import (
    AccessRequest,
    Dataset,
    DatasetColumn,
    DatasetMetric,
    DatasetVersion,
    LineageEdge,
    Team,
    User,
)
from app.models.enums import AccessRequestStatus, QualityStatus, Role
from app.schemas.common import Page
from app.schemas.datasets import (
    CertifyRequest,
    DatasetCreate,
    DatasetOut,
    DatasetPermissions,
    DatasetSummary,
    DatasetUpdate,
    DatasetVersionOut,
    MetricPoint,
    OverviewStats,
)
from app.services import datasets as svc
from app.services import permissions
from app.services.audit import record_audit
from app.services.freshness import FRESHNESS_SLA
from app.services.lineage import direct_counts
from app.services.outbox import enqueue_index

router = APIRouter(tags=["datasets"])


async def to_out(session: AsyncSession, dataset: Dataset, user: User) -> DatasetOut:
    ups, downs = await direct_counts(session, [dataset.id])
    open_request = await session.scalar(
        select(func.count())
        .select_from(AccessRequest)
        .where(
            AccessRequest.dataset_id == dataset.id,
            AccessRequest.requester_id == user.id,
            AccessRequest.status == AccessRequestStatus.PENDING,
        )
    )
    can_manage = permissions.can_manage_dataset(user, dataset)
    certified_by = (
        await session.get(User, dataset.certified_by_id) if dataset.certified_by_id else None
    )
    base = DatasetSummary.model_validate(dataset).model_dump()
    return DatasetOut(
        **base,
        description=dataset.description,
        version=dataset.version,
        certified_at=dataset.certified_at,
        certified_by=certified_by,
        columns=dataset.columns,
        created_at=dataset.created_at,
        permissions=DatasetPermissions(
            can_edit=can_manage, can_certify=can_manage, can_delete=permissions.is_admin(user)
        ),
        upstream_count=ups.get(dataset.id, 0),
        downstream_count=downs.get(dataset.id, 0),
        open_access_request=bool(open_request),
    )


def _apply_list_filters(
    stmt: Select[Any],
    q: str | None,
    domain: list[str],
    owner: list[str],
    certified: bool | None,
    quality: list[QualityStatus],
) -> Select[Any]:
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(or_(func.lower(Dataset.title).like(like), Dataset.urn.like(like)))
    if domain:
        stmt = stmt.where(Dataset.domain.in_(domain))
    if owner:
        stmt = stmt.where(Dataset.owner_team_id.in_(select(Team.id).where(Team.slug.in_(owner))))
    if certified is not None:
        stmt = stmt.where(Dataset.certified.is_(certified))
    if quality:
        stmt = stmt.where(Dataset.quality_status.in_(quality))
    return stmt


@router.get("/datasets")
async def list_datasets(
    session: SessionDep,
    _: CurrentUser,
    q: str | None = None,
    domain: Annotated[list[str], Query()] = [],  # noqa: B006
    owner: Annotated[list[str], Query()] = [],  # noqa: B006
    certified: bool | None = None,
    quality: Annotated[list[QualityStatus], Query()] = [],  # noqa: B006
    sort: Literal["title", "-updated_at", "-row_count"] = "title",
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> Page[DatasetSummary]:
    """Database-backed listing for pickers and browsing. Use `/search` for relevance search."""
    stmt = _apply_list_filters(select(Dataset), q, domain, owner, certified, quality)
    total = await session.scalar(select(func.count()).select_from(stmt.order_by(None).subquery()))
    orders: dict[str, Any] = {
        "title": Dataset.title.asc(),
        "-updated_at": Dataset.updated_at.desc(),
        "-row_count": Dataset.row_count.desc().nulls_last(),
    }
    order = orders[sort]
    rows = (await session.scalars(stmt.order_by(order).offset((page - 1) * size).limit(size))).all()
    return Page(
        items=[DatasetSummary.model_validate(d) for d in rows],
        total=total or 0,
        page=page,
        size=size,
    )


@router.post("/datasets", status_code=201)
async def create_dataset(
    body: DatasetCreate, session: SessionDep, user: StewardUser, queue: QueueDep
) -> DatasetOut:
    if user.role == Role.STEWARD and body.owner_team_id != user.team_id:
        raise PermissionDeniedError("Stewards can only register datasets for their own team")
    dataset = await svc.create_dataset(session, user, body)
    await session.commit()
    await queue.kick_indexer()
    dataset = await svc.get_dataset_or_404(session, dataset.id)
    return await to_out(session, dataset, user)


@router.get("/datasets/{dataset_id}")
async def get_dataset(dataset_id: uuid.UUID, session: SessionDep, user: CurrentUser) -> DatasetOut:
    dataset = await svc.get_dataset_or_404(session, dataset_id)
    return await to_out(session, dataset, user)


@router.patch("/datasets/{dataset_id}")
async def update_dataset(
    dataset_id: uuid.UUID,
    body: DatasetUpdate,
    session: SessionDep,
    user: CurrentUser,
    queue: QueueDep,
) -> DatasetOut:
    dataset = await svc.get_dataset_or_404(session, dataset_id)
    permissions.ensure_can_manage(user, dataset)
    fields = body.model_dump(exclude_unset=True, exclude={"expected_version", "columns"})
    if "owner_team_id" in fields and not permissions.is_admin(user):
        raise PermissionDeniedError("Only admins can transfer dataset ownership")
    await svc.update_dataset(
        session,
        user,
        dataset,
        fields,
        columns=body.columns,
        expected_version=body.expected_version,
    )
    await session.commit()
    await queue.kick_indexer()
    await session.refresh(dataset)
    return await to_out(session, dataset, user)


@router.delete("/datasets/{dataset_id}", status_code=204)
async def delete_dataset(
    dataset_id: uuid.UUID, session: SessionDep, user: AdminUser, queue: QueueDep
) -> Response:
    dataset = await svc.get_dataset_or_404(session, dataset_id)
    record_audit(session, user, "dataset.delete", "dataset", dataset.id, {"urn": dataset.urn})
    enqueue_index(session, [dataset.id], op="delete")
    # Neighbours' downstream counts change too.
    neighbours = (
        await session.scalars(
            select(LineageEdge.upstream_id).where(LineageEdge.downstream_id == dataset.id)
        )
    ).all()
    enqueue_index(session, neighbours)
    await session.delete(dataset)
    await session.commit()
    await queue.kick_indexer()
    return Response(status_code=204)


@router.post("/datasets/{dataset_id}/certification")
async def certify_dataset(
    dataset_id: uuid.UUID,
    body: CertifyRequest,
    session: SessionDep,
    user: CurrentUser,
    queue: QueueDep,
) -> DatasetOut:
    dataset = await svc.get_dataset_or_404(session, dataset_id)
    permissions.ensure_can_manage(user, dataset)
    await svc.set_certification(session, user, dataset, body.certified, body.note)
    await session.commit()
    await queue.kick_indexer()
    await session.refresh(dataset)
    return await to_out(session, dataset, user)


@router.get("/datasets/{dataset_id}/history")
async def dataset_history(
    dataset_id: uuid.UUID,
    session: SessionDep,
    _: CurrentUser,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> Page[DatasetVersionOut]:
    await svc.get_dataset_or_404(session, dataset_id)
    base = select(DatasetVersion).where(DatasetVersion.dataset_id == dataset_id)
    total = await session.scalar(select(func.count()).select_from(base.subquery()))
    rows = (
        await session.scalars(
            base.order_by(DatasetVersion.version.desc()).offset((page - 1) * size).limit(size)
        )
    ).all()
    return Page(
        items=[DatasetVersionOut.model_validate(v) for v in rows],
        total=total or 0,
        page=page,
        size=size,
    )


@router.get("/datasets/{dataset_id}/history/{version}")
async def dataset_version_snapshot(
    dataset_id: uuid.UUID, version: int, session: SessionDep, _: CurrentUser
) -> dict[str, Any]:
    row = await session.scalar(
        select(DatasetVersion).where(
            DatasetVersion.dataset_id == dataset_id, DatasetVersion.version == version
        )
    )
    if row is None:
        raise NotFoundError("Version not found")
    return {"version": row.version, "changed_at": row.changed_at, "snapshot": row.snapshot}


@router.get("/datasets/{dataset_id}/metrics")
async def dataset_metrics(
    dataset_id: uuid.UUID,
    session: SessionDep,
    _: CurrentUser,
    days: Annotated[int, Query(ge=1, le=365)] = 30,
) -> list[MetricPoint]:
    since = date.today() - timedelta(days=days)
    rows = (
        await session.scalars(
            select(DatasetMetric)
            .where(DatasetMetric.dataset_id == dataset_id, DatasetMetric.observed_on >= since)
            .order_by(DatasetMetric.observed_on)
        )
    ).all()
    return [MetricPoint.model_validate(r) for r in rows]


@router.get("/domains")
async def list_domains(session: SessionDep, _: CurrentUser) -> list[dict[str, Any]]:
    rows = await session.execute(
        select(Dataset.domain, func.count(), func.count().filter(Dataset.certified.is_(True)))
        .group_by(Dataset.domain)
        .order_by(func.count().desc())
    )
    return [{"domain": r[0], "datasets": r[1], "certified": r[2]} for r in rows]


@router.get("/tags")
async def list_tags(session: SessionDep, _: CurrentUser, limit: int = 50) -> list[dict[str, Any]]:
    tag = func.unnest(Dataset.tags).label("tag")
    sub = select(tag).subquery()
    rows = await session.execute(
        select(sub.c.tag, func.count())
        .group_by(sub.c.tag)
        .order_by(func.count().desc())
        .limit(limit)
    )
    return [{"tag": r[0], "count": r[1]} for r in rows]


@router.get("/stats/overview")
async def overview(session: SessionDep, user: CurrentUser) -> OverviewStats:
    now = datetime.now(UTC)
    total = await session.scalar(select(func.count()).select_from(Dataset)) or 0
    certified = (
        await session.scalar(select(func.count()).select_from(Dataset).where(Dataset.certified))
        or 0
    )
    pii = (
        await session.scalar(
            select(func.count(func.distinct(DatasetColumn.dataset_id))).where(DatasetColumn.is_pii)
        )
        or 0
    )
    failing = (
        await session.scalar(
            select(func.count())
            .select_from(Dataset)
            .where(Dataset.quality_status == QualityStatus.FAILING)
        )
        or 0
    )
    stale_conditions = [
        and_(Dataset.update_frequency == freq, Dataset.last_refreshed_at < now - sla)
        for freq, sla in FRESHNESS_SLA.items()
        if sla is not None
    ]
    stale = (
        await session.scalar(
            select(func.count()).select_from(Dataset).where(or_(*stale_conditions))
        )
        or 0
    )
    edges = await session.scalar(select(func.count()).select_from(LineageEdge)) or 0
    domains = await list_domains(session, user)
    recent = (
        await session.scalars(select(Dataset).order_by(Dataset.updated_at.desc()).limit(8))
    ).all()
    pending_stmt = (
        select(func.count())
        .select_from(AccessRequest)
        .where(AccessRequest.status == AccessRequestStatus.PENDING)
    )
    if user.role == Role.STEWARD:
        pending_stmt = pending_stmt.join(Dataset).where(Dataset.owner_team_id == user.team_id)
    elif user.role == Role.VIEWER:
        pending_stmt = pending_stmt.where(AccessRequest.requester_id == user.id)
    pending = await session.scalar(pending_stmt) or 0
    return OverviewStats(
        datasets=total,
        certified=certified,
        with_pii=pii,
        stale=stale,
        failing_quality=failing,
        domains=domains,
        recently_updated=[DatasetSummary.model_validate(d) for d in recent],
        pending_access_requests=pending,
        lineage_edges=edges,
    )
