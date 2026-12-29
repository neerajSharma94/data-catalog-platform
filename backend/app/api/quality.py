import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select

from app.api.queue import QueueDep
from app.core.deps import CurrentUser, SessionDep
from app.core.errors import NotFoundError, ValidationFailedError
from app.models import Dataset, QualityCheck, QualityCheckRun
from app.models.enums import CheckStatus, CheckType, QualityStatus, Severity
from app.schemas.common import ORMModel
from app.services import datasets as dataset_service
from app.services import permissions
from app.services import quality as svc
from app.services.audit import record_audit

router = APIRouter(tags=["quality"])


class CheckCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    check_type: CheckType
    column_name: str | None = Field(default=None, max_length=128)
    threshold: float | None = Field(default=None, ge=0)
    severity: Severity = Severity.WARNING
    enabled: bool = True

    @model_validator(mode="after")
    def column_required(self) -> "CheckCreate":
        if self.check_type == CheckType.NULL_RATE and not self.column_name:
            raise ValueError("Null-rate checks require column_name")
        return self


class CheckUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    threshold: float | None = Field(default=None, ge=0)
    severity: Severity | None = None
    enabled: bool | None = None


class RunOut(ORMModel):
    id: int
    status: CheckStatus
    observed_value: float | None
    message: str
    ran_at: datetime


class CheckOut(ORMModel):
    id: uuid.UUID
    name: str
    check_type: CheckType
    column_name: str | None
    threshold: float | None
    severity: Severity
    enabled: bool
    last_status: CheckStatus | None
    last_run_at: datetime | None
    history: list[RunOut] = []


async def _checks_with_history(
    session: SessionDep, dataset_id: uuid.UUID, limit: int = 30
) -> list[CheckOut]:
    checks = (
        await session.scalars(
            select(QualityCheck)
            .where(QualityCheck.dataset_id == dataset_id)
            .order_by(QualityCheck.created_at)
        )
    ).all()
    if not checks:
        return []
    ranked = (
        select(
            QualityCheckRun,
            func.row_number()
            .over(partition_by=QualityCheckRun.check_id, order_by=QualityCheckRun.ran_at.desc())
            .label("rn"),
        )
        .where(QualityCheckRun.dataset_id == dataset_id)
        .subquery()
    )
    runs = (
        (
            await session.execute(
                select(QualityCheckRun)
                .join(ranked, ranked.c.id == QualityCheckRun.id)
                .where(ranked.c.rn <= limit)
                .order_by(QualityCheckRun.ran_at)
            )
        )
        .scalars()
        .all()
    )
    by_check: dict[uuid.UUID, list[RunOut]] = {}
    for r in runs:
        by_check.setdefault(r.check_id, []).append(RunOut.model_validate(r))
    out = []
    for c in checks:
        item = CheckOut.model_validate(c)
        item.history = by_check.get(c.id, [])
        out.append(item)
    return out


@router.get("/datasets/{dataset_id}/quality-checks")
async def list_checks(dataset_id: uuid.UUID, session: SessionDep, _: CurrentUser) -> list[CheckOut]:
    await dataset_service.get_dataset_or_404(session, dataset_id)
    return await _checks_with_history(session, dataset_id)


@router.post("/datasets/{dataset_id}/quality-checks", status_code=201)
async def create_check(
    dataset_id: uuid.UUID, body: CheckCreate, session: SessionDep, user: CurrentUser
) -> CheckOut:
    dataset = await dataset_service.get_dataset_or_404(session, dataset_id)
    permissions.ensure_can_manage(user, dataset)
    if body.column_name and body.column_name not in {c.name for c in dataset.columns}:
        raise ValidationFailedError(f"Unknown column '{body.column_name}'")
    check = QualityCheck(dataset_id=dataset_id, created_by_id=user.id, **body.model_dump())
    session.add(check)
    await session.flush()
    record_audit(
        session, user, "quality.create_check", "quality_check", check.id, {"dataset": dataset.urn}
    )
    await session.commit()
    await session.refresh(check)
    return CheckOut.model_validate(check)


async def _get_check(
    session: SessionDep, check_id: uuid.UUID, user: CurrentUser
) -> tuple[QualityCheck, Dataset]:
    check = await session.get(QualityCheck, check_id)
    if check is None:
        raise NotFoundError("Check not found")
    dataset = await dataset_service.get_dataset_or_404(session, check.dataset_id)
    permissions.ensure_can_manage(user, dataset)
    return check, dataset


@router.patch("/quality-checks/{check_id}")
async def update_check(
    check_id: uuid.UUID, body: CheckUpdate, session: SessionDep, user: CurrentUser
) -> CheckOut:
    check, _ = await _get_check(session, check_id, user)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(check, k, v)
    record_audit(
        session,
        user,
        "quality.update_check",
        "quality_check",
        check.id,
        body.model_dump(exclude_unset=True),
    )
    await session.commit()
    await session.refresh(check)
    return CheckOut.model_validate(check)


@router.delete("/quality-checks/{check_id}", status_code=204)
async def delete_check(check_id: uuid.UUID, session: SessionDep, user: CurrentUser) -> Response:
    check, _ = await _get_check(session, check_id, user)
    record_audit(session, user, "quality.delete_check", "quality_check", check.id)
    await session.delete(check)
    await session.commit()
    return Response(status_code=204)


@router.post("/datasets/{dataset_id}/quality-checks/run")
async def run_checks(
    dataset_id: uuid.UUID, session: SessionDep, user: CurrentUser, queue: QueueDep
) -> list[CheckOut]:
    dataset = await dataset_service.get_dataset_or_404(session, dataset_id)
    permissions.ensure_can_manage(user, dataset)
    await svc.run_checks_for_dataset(session, dataset)
    await session.commit()
    await queue.kick_indexer()
    return await _checks_with_history(session, dataset_id)


@router.get("/quality/overview")
async def quality_overview(
    session: SessionDep,
    _: CurrentUser,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> dict[str, Any]:
    by_status = dict(
        (
            await session.execute(
                select(Dataset.quality_status, func.count()).group_by(Dataset.quality_status)
            )
        ).all()
    )
    failing = (
        await session.execute(
            select(QualityCheck, Dataset.title, Dataset.urn)
            .join(Dataset, Dataset.id == QualityCheck.dataset_id)
            .where(QualityCheck.last_status.in_([CheckStatus.FAIL, CheckStatus.WARN]))
            .order_by(QualityCheck.last_status, QualityCheck.last_run_at.desc())
            .limit(limit)
        )
    ).all()
    checks_total = await session.scalar(select(func.count()).select_from(QualityCheck)) or 0
    day = func.date_trunc("day", QualityCheckRun.ran_at).label("day")
    runs = await session.execute(
        select(day, QualityCheckRun.status, func.count())
        .where(QualityCheckRun.ran_at >= datetime.now(UTC) - timedelta(days=30))
        .group_by(day, QualityCheckRun.status)
        .order_by(day)
    )
    daily: dict[str, dict[str, Any]] = {}
    for bucket, run_status, count in runs:
        key = bucket.date().isoformat()
        entry = daily.setdefault(key, {"date": key, **{s.value: 0 for s in CheckStatus}})
        entry[run_status.value] += count
    return {
        "datasets_by_status": {s.value: int(by_status.get(s, 0)) for s in QualityStatus},
        "checks_total": checks_total,
        "daily_runs": list(daily.values()),
        "attention": [
            {
                "check_id": str(c.id),
                "dataset_id": str(c.dataset_id),
                "dataset_title": title,
                "dataset_urn": urn,
                "name": c.name,
                "check_type": c.check_type.value,
                "status": c.last_status.value if c.last_status else None,
                "severity": c.severity.value,
                "last_run_at": c.last_run_at,
            }
            for c, title, urn in failing
        ],
    }
