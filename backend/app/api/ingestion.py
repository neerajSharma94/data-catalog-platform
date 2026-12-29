import uuid
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, Query, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.api.queue import QueueDep
from app.core.config import get_settings
from app.core.deps import AdminUser, CurrentUser, SessionDep, StewardUser
from app.core.errors import (
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
    ValidationFailedError,
)
from app.models import IngestionJob, SearchOutbox, Team
from app.models.enums import JobKind, JobStatus, Role
from app.schemas.common import Page, UserRef
from app.services.audit import record_audit
from app.services.ingestion import parse_manifest

router = APIRouter(tags=["ingestion"])


class JobOut(BaseModel):
    id: uuid.UUID
    kind: JobKind
    source_name: str
    status: JobStatus
    progress: int
    total: int
    stats: dict[str, int]
    error: str | None
    created_by: UserRef | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None

    model_config = {"from_attributes": True}


class JobDetail(JobOut):
    log: list[dict[str, Any]]
    params: dict[str, Any]


class PostgresJobCreate(BaseModel):
    source_name: str
    owner_team_id: uuid.UUID
    schemas: list[str] = Field(default_factory=list, max_length=50)
    tags: list[str] = Field(default_factory=list, max_length=10)


def _detail(job: IngestionJob) -> JobDetail:
    params = {k: v for k, v in job.params.items() if k != "content"}
    return JobDetail.model_validate(
        {**JobOut.model_validate(job).model_dump(), "log": job.log, "params": params}
    )


async def _check_team(session: SessionDep, user: StewardUser, team_id: uuid.UUID) -> None:
    if await session.get(Team, team_id) is None:
        raise NotFoundError("Owner team not found")
    if user.role == Role.STEWARD and user.team_id != team_id:
        raise PermissionDeniedError("Stewards can only ingest datasets for their own team")


@router.get("/ingestion/sources")
async def list_sources(_: CurrentUser) -> list[dict[str, str]]:
    # Names only: connection strings never leave the server.
    return [{"name": name, "kind": "postgres"} for name in get_settings().ingestion_source_map]


@router.post("/ingestion/jobs/postgres", status_code=202)
async def create_postgres_job(
    body: PostgresJobCreate, session: SessionDep, user: StewardUser, queue: QueueDep
) -> JobDetail:
    if body.source_name not in get_settings().ingestion_source_map:
        raise ValidationFailedError(f"Unknown source '{body.source_name}'")
    await _check_team(session, user, body.owner_team_id)
    running = await session.scalar(
        select(func.count())
        .select_from(IngestionJob)
        .where(
            IngestionJob.source_name == body.source_name,
            IngestionJob.status.in_([JobStatus.QUEUED, JobStatus.RUNNING]),
        )
    )
    if running:
        raise ConflictError("A scan of this source is already queued or running")
    job = IngestionJob(
        kind=JobKind.POSTGRES,
        source_name=body.source_name,
        params={
            "owner_team_id": str(body.owner_team_id),
            "schemas": body.schemas,
            "tags": body.tags,
        },
        created_by_id=user.id,
        log=[],
        stats={},
    )
    session.add(job)
    await session.flush()
    record_audit(
        session, user, "ingestion.start", "ingestion_job", job.id, {"source": body.source_name}
    )
    await session.commit()
    await queue.enqueue("run_ingestion", str(job.id))
    await session.refresh(job)
    return _detail(job)


@router.post("/ingestion/jobs/manifest", status_code=202)
async def create_manifest_job(
    session: SessionDep,
    user: StewardUser,
    queue: QueueDep,
    file: Annotated[UploadFile, File(description="JSON or CSV manifest")],
    source_name: Annotated[str, Form(max_length=120)] = "manifest-upload",
) -> JobDetail:
    settings = get_settings()
    raw = await file.read(settings.max_manifest_bytes + 1)
    if len(raw) > settings.max_manifest_bytes:
        raise ValidationFailedError("Manifest is too large")
    filename = (file.filename or "").lower()
    fmt = "csv" if filename.endswith(".csv") or file.content_type == "text/csv" else "json"
    try:
        content = raw.decode("utf-8-sig")
        rows = parse_manifest(content, fmt)
    except (UnicodeDecodeError, ValueError) as exc:
        raise ValidationFailedError(f"Could not parse manifest: {exc}") from exc
    if not rows:
        raise ValidationFailedError("Manifest contains no datasets")
    if user.role == Role.STEWARD:
        team = await session.get(Team, user.team_id) if user.team_id else None
        foreign = {r.get("owner_team") for r in rows if isinstance(r, dict)} - {
            team.slug if team else None
        }
        if foreign:
            raise PermissionDeniedError(
                "Stewards can only import datasets for their own team "
                f"(found: {', '.join(sorted(str(f) for f in foreign))})"
            )
    job = IngestionJob(
        kind=JobKind.MANIFEST,
        source_name=source_name or file.filename or "manifest-upload",
        params={"format": fmt, "filename": file.filename, "content": content},
        total=len(rows),
        created_by_id=user.id,
        log=[],
        stats={},
    )
    session.add(job)
    await session.flush()
    record_audit(
        session, user, "ingestion.start", "ingestion_job", job.id, {"manifest": file.filename}
    )
    await session.commit()
    await queue.enqueue("run_ingestion", str(job.id))
    await session.refresh(job)
    return _detail(job)


@router.get("/ingestion/jobs")
async def list_jobs(
    session: SessionDep,
    _: CurrentUser,
    status: JobStatus | None = None,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> Page[JobOut]:
    stmt = select(IngestionJob)
    if status:
        stmt = stmt.where(IngestionJob.status == status)
    total = await session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = (
        await session.scalars(
            stmt.order_by(IngestionJob.created_at.desc()).offset((page - 1) * size).limit(size)
        )
    ).all()
    return Page(
        items=[JobOut.model_validate(j) for j in rows], total=total or 0, page=page, size=size
    )


@router.get("/ingestion/jobs/{job_id}")
async def get_job(job_id: uuid.UUID, session: SessionDep, _: CurrentUser) -> JobDetail:
    job = await session.get(IngestionJob, job_id)
    if job is None:
        raise NotFoundError("Job not found")
    return _detail(job)


@router.post("/ingestion/jobs/{job_id}/retry", status_code=202)
async def retry_job(
    job_id: uuid.UUID, session: SessionDep, user: StewardUser, queue: QueueDep
) -> JobDetail:
    job = await session.get(IngestionJob, job_id)
    if job is None:
        raise NotFoundError("Job not found")
    if job.status != JobStatus.FAILED or job.kind == JobKind.REINDEX:
        raise ConflictError("Only failed ingestion jobs can be retried")
    job.status = JobStatus.QUEUED
    job.progress = 0
    record_audit(session, user, "ingestion.retry", "ingestion_job", job.id)
    await session.commit()
    await queue.enqueue("run_ingestion", str(job.id))
    return _detail(job)


@router.post("/admin/reindex", status_code=202)
async def reindex(session: SessionDep, user: AdminUser, queue: QueueDep) -> JobDetail:
    job = IngestionJob(
        kind=JobKind.REINDEX,
        source_name="opensearch",
        params={},
        created_by_id=user.id,
        log=[],
        stats={},
    )
    session.add(job)
    await session.flush()
    record_audit(session, user, "search.reindex", "ingestion_job", job.id)
    await session.commit()
    await queue.enqueue("reindex", str(job.id))
    await session.refresh(job)
    return _detail(job)


@router.get("/admin/outbox")
async def outbox_status(session: SessionDep, _: AdminUser) -> dict[str, Any]:
    pending = await session.scalar(
        select(func.count()).select_from(SearchOutbox).where(SearchOutbox.processed_at.is_(None))
    )
    failed = (
        await session.scalars(
            select(SearchOutbox)
            .where(SearchOutbox.last_error.is_not(None))
            .order_by(SearchOutbox.id.desc())
            .limit(10)
        )
    ).all()
    return {
        "pending": pending or 0,
        "recent_errors": [
            {
                "id": r.id,
                "dataset_id": str(r.dataset_id),
                "attempts": r.attempts,
                "error": r.last_error,
            }
            for r in failed
        ],
    }
