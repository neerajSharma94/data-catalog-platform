"""Lineage graph queries. Edges live in Postgres; traversals are recursive CTEs with a depth
limit and per-path cycle protection, so even a malformed graph cannot loop forever."""

import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import func, or_, select, text
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ConflictError
from app.models import ColumnLineage, Dashboard, DashboardTile, Dataset, LineageEdge

MAX_DEPTH = 10
MAX_NODES = 400

_TRAVERSE_SQL = {
    # Walk towards sources: follow edges whose downstream end is the current node.
    "up": text(
        """
        WITH RECURSIVE walk(id, depth, path) AS (
            SELECT e.upstream_id, 1, ARRAY[e.downstream_id, e.upstream_id]
            FROM lineage_edges e WHERE e.downstream_id = :root
          UNION ALL
            SELECT e.upstream_id, w.depth + 1, w.path || e.upstream_id
            FROM lineage_edges e JOIN walk w ON e.downstream_id = w.id
            WHERE w.depth < :max_depth AND NOT e.upstream_id = ANY(w.path)
        )
        SELECT id, MIN(depth) AS depth FROM walk GROUP BY id
        """
    ),
    # Walk towards consumers.
    "down": text(
        """
        WITH RECURSIVE walk(id, depth, path) AS (
            SELECT e.downstream_id, 1, ARRAY[e.upstream_id, e.downstream_id]
            FROM lineage_edges e WHERE e.upstream_id = :root
          UNION ALL
            SELECT e.downstream_id, w.depth + 1, w.path || e.downstream_id
            FROM lineage_edges e JOIN walk w ON e.upstream_id = w.id
            WHERE w.depth < :max_depth AND NOT e.downstream_id = ANY(w.path)
        )
        SELECT id, MIN(depth) AS depth FROM walk GROUP BY id
        """
    ),
}

_COLUMN_IMPACT_SQL = text(
    """
    WITH RECURSIVE impacted(dataset_id, column_name, depth, path) AS (
        SELECT e.downstream_id, cl.downstream_column, 1, ARRAY[e.upstream_id, e.downstream_id]
        FROM column_lineage cl JOIN lineage_edges e ON e.id = cl.edge_id
        WHERE e.upstream_id = :root AND cl.upstream_column = :column
      UNION ALL
        SELECT e.downstream_id, cl.downstream_column, i.depth + 1, i.path || e.downstream_id
        FROM impacted i
        JOIN lineage_edges e ON e.upstream_id = i.dataset_id
        JOIN column_lineage cl ON cl.edge_id = e.id AND cl.upstream_column = i.column_name
        WHERE i.depth < :max_depth AND NOT e.downstream_id = ANY(i.path)
    )
    SELECT dataset_id, column_name, MIN(depth) AS depth
    FROM impacted GROUP BY dataset_id, column_name
    """
)


async def traverse(
    session: AsyncSession, root: uuid.UUID, direction: str, max_depth: int
) -> dict[uuid.UUID, int]:
    if max_depth <= 0:
        return {}
    rows = await session.execute(
        _TRAVERSE_SQL[direction], {"root": root, "max_depth": min(max_depth, MAX_DEPTH)}
    )
    return {r.id: r.depth for r in rows}


async def direct_counts(
    session: AsyncSession, ids: list[uuid.UUID]
) -> tuple[dict[uuid.UUID, int], dict[uuid.UUID, int]]:
    """(upstream_count, downstream_count) of direct neighbours for each id."""
    ups = await session.execute(
        select(LineageEdge.downstream_id, func.count())
        .where(LineageEdge.downstream_id.in_(ids))
        .group_by(LineageEdge.downstream_id)
    )
    downs = await session.execute(
        select(LineageEdge.upstream_id, func.count())
        .where(LineageEdge.upstream_id.in_(ids))
        .group_by(LineageEdge.upstream_id)
    )
    return {r[0]: int(r[1]) for r in ups}, {r[0]: int(r[1]) for r in downs}


def _node(d: Dataset, depth: int, up: int, down: int) -> dict[str, Any]:
    return {
        "id": d.id,
        "urn": d.urn,
        "name": d.name,
        "title": d.title,
        "domain": d.domain,
        "dataset_type": d.dataset_type,
        "owner_team": d.owner_team.name,
        "certified": d.certified,
        "quality_status": d.quality_status,
        "freshness_status": d.freshness_status,
        "has_pii": d.has_pii,
        "depth": depth,
        "upstream_count": up,
        "downstream_count": down,
        "columns": [
            {"name": c.name, "data_type": c.data_type, "is_pii": c.is_pii} for c in d.columns
        ],
    }


async def lineage_graph(
    session: AsyncSession, root: uuid.UUID, upstream_depth: int, downstream_depth: int
) -> dict[str, Any]:
    ups = await traverse(session, root, "up", upstream_depth)
    downs = await traverse(session, root, "down", downstream_depth)
    depth_of: dict[uuid.UUID, int] = {root: 0}
    for i, dep in ups.items():
        depth_of.setdefault(i, -dep)
    for i, dep in downs.items():
        depth_of.setdefault(i, dep)

    truncated = len(depth_of) > MAX_NODES
    if truncated:
        keep = sorted(depth_of, key=lambda i: abs(depth_of[i]))[:MAX_NODES]
        depth_of = {i: depth_of[i] for i in keep}

    ids = list(depth_of)
    datasets = (await session.scalars(select(Dataset).where(Dataset.id.in_(ids)))).all()
    up_counts, down_counts = await direct_counts(session, ids)
    edges = (
        await session.scalars(
            select(LineageEdge).where(
                LineageEdge.upstream_id.in_(ids), LineageEdge.downstream_id.in_(ids)
            )
        )
    ).all()
    return {
        "root_id": root,
        "truncated": truncated,
        "nodes": [
            _node(d, depth_of[d.id], up_counts.get(d.id, 0), down_counts.get(d.id, 0))
            for d in datasets
        ],
        "edges": [
            {
                "id": e.id,
                "source": e.upstream_id,
                "target": e.downstream_id,
                "transformation": e.transformation,
                "column_mappings": [
                    {
                        "source_column": m.upstream_column,
                        "target_column": m.downstream_column,
                        "transform": m.transform,
                    }
                    for m in e.column_mappings
                ],
            }
            for e in edges
        ],
    }


@dataclass
class ImpactedDataset:
    dataset: Dataset
    depth: int
    columns: list[str]


async def impact_analysis(
    session: AsyncSession, root: uuid.UUID, column: str | None = None
) -> dict[str, Any]:
    """Everything downstream of `root` (optionally of a single column), grouped by owner
    team, plus dashboards that chart any impacted dataset."""
    impacted_cols: dict[uuid.UUID, list[str]] = {}
    if column:
        rows = await session.execute(
            _COLUMN_IMPACT_SQL, {"root": root, "column": column, "max_depth": MAX_DEPTH}
        )
        depth_of: dict[uuid.UUID, int] = {}
        for r in rows:
            depth_of[r.dataset_id] = min(depth_of.get(r.dataset_id, MAX_DEPTH), r.depth)
            impacted_cols.setdefault(r.dataset_id, []).append(r.column_name)
    else:
        depth_of = await traverse(session, root, "down", MAX_DEPTH)

    ids = list(depth_of)
    datasets = (
        (await session.scalars(select(Dataset).where(Dataset.id.in_(ids)))).all() if ids else []
    )
    by_team: dict[str, list[dict[str, Any]]] = {}
    items = []
    for d in sorted(datasets, key=lambda x: (depth_of[x.id], x.title)):
        item = {
            "id": d.id,
            "urn": d.urn,
            "title": d.title,
            "domain": d.domain,
            "owner_team": d.owner_team.name,
            "certified": d.certified,
            "quality_status": d.quality_status,
            "depth": depth_of[d.id],
            "columns": sorted(impacted_cols.get(d.id, [])),
        }
        items.append(item)
        by_team.setdefault(d.owner_team.name, []).append(item)

    dashboards: list[dict[str, Any]] = []
    if ids:
        str_ids = [str(i) for i in [*ids, root]]
        rows = await session.execute(
            select(Dashboard.id, Dashboard.name, func.count(DashboardTile.id))
            .join(DashboardTile, DashboardTile.dashboard_id == Dashboard.id)
            .where(
                or_(
                    DashboardTile.config["dataset_ids"].has_any(array(str_ids)),
                    DashboardTile.config["dataset_id"].astext.in_(str_ids),
                )
            )
            .group_by(Dashboard.id, Dashboard.name)
        )
        dashboards = [{"id": r[0], "name": r[1], "tiles": int(r[2])} for r in rows]

    return {
        "root_id": root,
        "column": column,
        "total": len(items),
        "max_depth": max(depth_of.values(), default=0),
        "certified_impacted": sum(1 for i in items if i["certified"]),
        "teams": [
            {"team": t, "count": len(v)}
            for t, v in sorted(by_team.items(), key=lambda kv: -len(kv[1]))
        ],
        "datasets": items,
        "dashboards": dashboards,
    }


async def would_create_cycle(
    session: AsyncSession, upstream: uuid.UUID, downstream: uuid.UUID
) -> bool:
    """Adding upstream -> downstream creates a cycle iff upstream is reachable from downstream."""
    reachable = await traverse(session, downstream, "down", MAX_DEPTH * 3)
    return upstream in reachable


async def add_edge(
    session: AsyncSession,
    upstream: uuid.UUID,
    downstream: uuid.UUID,
    transformation: str,
    actor_id: uuid.UUID | None,
    column_mappings: list[tuple[str, str, str]] | None = None,
) -> LineageEdge:
    if upstream == downstream:
        raise ConflictError("A dataset cannot be its own upstream")
    existing = await session.scalar(
        select(LineageEdge).where(
            LineageEdge.upstream_id == upstream, LineageEdge.downstream_id == downstream
        )
    )
    if existing is not None:
        raise ConflictError("This lineage edge already exists")
    if await would_create_cycle(session, upstream, downstream):
        raise ConflictError("Adding this edge would create a cycle in the lineage graph")
    edge = LineageEdge(
        upstream_id=upstream,
        downstream_id=downstream,
        transformation=transformation,
        created_by_id=actor_id,
        column_mappings=[
            ColumnLineage(upstream_column=u, downstream_column=d, transform=t)
            for u, d, t in (column_mappings or [])
        ],
    )
    session.add(edge)
    return edge
