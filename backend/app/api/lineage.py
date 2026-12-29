import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, Field

from app.api.queue import QueueDep
from app.core.deps import CurrentUser, SessionDep
from app.core.errors import NotFoundError
from app.models import LineageEdge
from app.models.enums import DatasetType, FreshnessStatus, QualityStatus
from app.services import datasets as dataset_service
from app.services import lineage as svc
from app.services import permissions
from app.services.audit import record_audit
from app.services.outbox import enqueue_index

router = APIRouter(tags=["lineage"])


class LineageColumn(BaseModel):
    name: str
    data_type: str
    is_pii: bool


class LineageNode(BaseModel):
    id: uuid.UUID
    urn: str
    name: str
    title: str
    domain: str
    dataset_type: DatasetType
    owner_team: str
    certified: bool
    quality_status: QualityStatus
    freshness_status: FreshnessStatus
    has_pii: bool
    depth: int
    upstream_count: int
    downstream_count: int
    columns: list[LineageColumn]


class ColumnMapping(BaseModel):
    source_column: str
    target_column: str
    transform: str


class LineageEdgeOut(BaseModel):
    id: uuid.UUID
    source: uuid.UUID
    target: uuid.UUID
    transformation: str
    column_mappings: list[ColumnMapping]


class LineageGraph(BaseModel):
    root_id: uuid.UUID
    truncated: bool
    nodes: list[LineageNode]
    edges: list[LineageEdgeOut]


class ImpactedDataset(BaseModel):
    id: uuid.UUID
    urn: str
    title: str
    domain: str
    owner_team: str
    certified: bool
    quality_status: QualityStatus
    depth: int
    columns: list[str]


class ImpactReport(BaseModel):
    root_id: uuid.UUID
    column: str | None
    total: int
    max_depth: int
    certified_impacted: int
    teams: list[dict[str, Any]]
    datasets: list[ImpactedDataset]
    dashboards: list[dict[str, Any]]


class EdgeCreate(BaseModel):
    upstream_id: uuid.UUID
    downstream_id: uuid.UUID
    transformation: str = Field(default="", max_length=200)
    column_mappings: list[ColumnMapping] = Field(default_factory=list, max_length=200)


@router.get("/datasets/{dataset_id}/lineage")
async def get_lineage(
    dataset_id: uuid.UUID,
    session: SessionDep,
    _: CurrentUser,
    upstream_depth: Annotated[int, Query(ge=0, le=svc.MAX_DEPTH)] = 2,
    downstream_depth: Annotated[int, Query(ge=0, le=svc.MAX_DEPTH)] = 2,
) -> LineageGraph:
    await dataset_service.get_dataset_or_404(session, dataset_id)
    graph = await svc.lineage_graph(session, dataset_id, upstream_depth, downstream_depth)
    return LineageGraph.model_validate(graph)


@router.get("/datasets/{dataset_id}/impact")
async def get_impact(
    dataset_id: uuid.UUID,
    session: SessionDep,
    _: CurrentUser,
    column: Annotated[str | None, Query(max_length=128)] = None,
) -> ImpactReport:
    """What breaks if this dataset (or one of its columns) changes?"""
    await dataset_service.get_dataset_or_404(session, dataset_id)
    return ImpactReport.model_validate(await svc.impact_analysis(session, dataset_id, column))


@router.post("/lineage/edges", status_code=201)
async def create_edge(
    body: EdgeCreate, session: SessionDep, user: CurrentUser, queue: QueueDep
) -> LineageEdgeOut:
    downstream = await dataset_service.get_dataset_or_404(session, body.downstream_id)
    await dataset_service.get_dataset_or_404(session, body.upstream_id)
    # Lineage is declared by whoever owns the consuming dataset.
    permissions.ensure_can_manage(user, downstream)
    edge = await svc.add_edge(
        session,
        body.upstream_id,
        body.downstream_id,
        body.transformation,
        user.id,
        [(m.source_column, m.target_column, m.transform) for m in body.column_mappings],
    )
    await session.flush()
    record_audit(
        session,
        user,
        "lineage.create",
        "lineage_edge",
        edge.id,
        {"upstream": str(body.upstream_id), "downstream": str(body.downstream_id)},
    )
    enqueue_index(session, [body.upstream_id, body.downstream_id])
    await session.commit()
    await queue.kick_indexer()
    return LineageEdgeOut(
        id=edge.id,
        source=edge.upstream_id,
        target=edge.downstream_id,
        transformation=edge.transformation,
        column_mappings=body.column_mappings,
    )


@router.delete("/lineage/edges/{edge_id}", status_code=204)
async def delete_edge(
    edge_id: uuid.UUID, session: SessionDep, user: CurrentUser, queue: QueueDep
) -> Response:
    edge = await session.get(LineageEdge, edge_id)
    if edge is None:
        raise NotFoundError("Edge not found")
    downstream = await dataset_service.get_dataset_or_404(session, edge.downstream_id)
    permissions.ensure_can_manage(user, downstream)
    record_audit(
        session,
        user,
        "lineage.delete",
        "lineage_edge",
        edge.id,
        {"upstream": str(edge.upstream_id), "downstream": str(edge.downstream_id)},
    )
    enqueue_index(session, [edge.upstream_id, edge.downstream_id])
    await session.delete(edge)
    await session.commit()
    await queue.kick_indexer()
    return Response(status_code=204)
