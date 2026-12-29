import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import CurrentUser, SessionDep
from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError
from app.models import AccessRequest, Dataset, Notification, User
from app.models.enums import AccessLevel, AccessRequestStatus, Role
from app.schemas.common import ORMModel, Page, UserRef
from app.services import datasets as dataset_service
from app.services import permissions
from app.services.audit import record_audit

router = APIRouter(tags=["access"])


class AccessRequestCreate(BaseModel):
    access_level: AccessLevel = AccessLevel.READ
    justification: str = Field(min_length=10, max_length=2000)


class Decision(BaseModel):
    approve: bool
    note: str | None = Field(default=None, max_length=1000)
    expires_in_days: int | None = Field(default=90, ge=1, le=365)


class DatasetRef(ORMModel):
    id: uuid.UUID
    urn: str
    title: str


class AccessRequestOut(ORMModel):
    id: uuid.UUID
    dataset: DatasetRef
    requester: UserRef
    access_level: AccessLevel
    justification: str
    status: AccessRequestStatus
    decided_by: UserRef | None
    decided_at: datetime | None
    decision_note: str | None
    expires_at: datetime | None
    created_at: datetime
    can_decide: bool = False


def _out(req: AccessRequest, user: User) -> AccessRequestOut:
    out = AccessRequestOut.model_validate(req)
    out.can_decide = (
        req.status == AccessRequestStatus.PENDING
        and req.requester_id != user.id
        and permissions.can_manage_dataset(user, req.dataset)
    )
    return out


async def _notify_stewards(
    session: AsyncSession, dataset: Dataset, title: str, body: str, link: str
) -> None:
    ids = (
        await session.scalars(
            select(User.id).where(
                User.team_id == dataset.owner_team_id, User.role == Role.STEWARD, User.is_active
            )
        )
    ).all()
    for uid in ids:
        session.add(
            Notification(user_id=uid, kind="access_request", title=title, body=body, link=link)
        )


@router.post("/datasets/{dataset_id}/access-requests", status_code=201)
async def request_access(
    dataset_id: uuid.UUID, body: AccessRequestCreate, session: SessionDep, user: CurrentUser
) -> AccessRequestOut:
    dataset = await dataset_service.get_dataset_or_404(session, dataset_id)
    now = datetime.now(UTC)
    existing = await session.scalar(
        select(AccessRequest).where(
            AccessRequest.dataset_id == dataset_id,
            AccessRequest.requester_id == user.id,
            AccessRequest.access_level == body.access_level,
            or_(
                AccessRequest.status == AccessRequestStatus.PENDING,
                (AccessRequest.status == AccessRequestStatus.APPROVED)
                & or_(AccessRequest.expires_at.is_(None), AccessRequest.expires_at > now),
            ),
        )
    )
    if existing is not None:
        raise ConflictError(
            "You already have a pending request or active grant for this dataset"
            if existing.status == AccessRequestStatus.PENDING
            else "You already have active access to this dataset",
            details={"request_id": str(existing.id)},
        )
    req = AccessRequest(
        dataset_id=dataset_id,
        requester_id=user.id,
        access_level=body.access_level,
        justification=body.justification,
    )
    session.add(req)
    await session.flush()
    record_audit(
        session,
        user,
        "access.request",
        "access_request",
        req.id,
        {"dataset": dataset.urn, "level": body.access_level.value},
    )
    await _notify_stewards(
        session,
        dataset,
        f"{user.full_name} requested {body.access_level.value} access",
        f"{dataset.title}: {body.justification[:140]}",
        "/access-requests?scope=inbox",
    )
    await session.commit()
    await session.refresh(req)
    return _out(req, user)


@router.get("/access-requests")
async def list_requests(
    session: SessionDep,
    user: CurrentUser,
    scope: Literal["mine", "inbox"] = "mine",
    status: AccessRequestStatus | None = None,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> Page[AccessRequestOut]:
    stmt = select(AccessRequest)
    if scope == "mine":
        stmt = stmt.where(AccessRequest.requester_id == user.id)
    elif user.role == Role.STEWARD:
        stmt = stmt.join(Dataset, Dataset.id == AccessRequest.dataset_id).where(
            Dataset.owner_team_id == user.team_id
        )
    elif user.role != Role.ADMIN:
        raise PermissionDeniedError("Only stewards and admins have an approvals inbox")
    if status:
        stmt = stmt.where(AccessRequest.status == status)
    total = await session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = (
        (
            await session.scalars(
                stmt.order_by(AccessRequest.created_at.desc()).offset((page - 1) * size).limit(size)
            )
        )
        .unique()
        .all()
    )
    return Page(items=[_out(r, user) for r in rows], total=total or 0, page=page, size=size)


async def _get(session: AsyncSession, request_id: uuid.UUID) -> AccessRequest:
    req = await session.get(AccessRequest, request_id)
    if req is None:
        raise NotFoundError("Access request not found")
    return req


@router.post("/access-requests/{request_id}/decision")
async def decide(
    request_id: uuid.UUID, body: Decision, session: SessionDep, user: CurrentUser
) -> AccessRequestOut:
    req = await _get(session, request_id)
    if req.status != AccessRequestStatus.PENDING:
        raise ConflictError(f"Request is already {req.status.value}")
    permissions.ensure_can_manage(user, req.dataset)
    if req.requester_id == user.id:
        raise PermissionDeniedError("You cannot decide on your own access request")
    now = datetime.now(UTC)
    req.status = AccessRequestStatus.APPROVED if body.approve else AccessRequestStatus.DENIED
    req.decided_by_id = user.id
    req.decided_at = now
    req.decision_note = body.note
    if body.approve and body.expires_in_days:
        req.expires_at = now + timedelta(days=body.expires_in_days)
    record_audit(
        session,
        user,
        "access.approve" if body.approve else "access.deny",
        "access_request",
        req.id,
        {"dataset": req.dataset.urn, "requester": req.requester.email, "note": body.note},
    )
    session.add(
        Notification(
            user_id=req.requester_id,
            kind="access_decision",
            title=f"Access {'approved' if body.approve else 'denied'}: {req.dataset.title}",
            body=body.note or "",
            link=f"/datasets/{req.dataset_id}",
        )
    )
    await session.commit()
    await session.refresh(req)
    return _out(req, user)


@router.post("/access-requests/{request_id}/cancel")
async def cancel(request_id: uuid.UUID, session: SessionDep, user: CurrentUser) -> AccessRequestOut:
    req = await _get(session, request_id)
    if req.requester_id != user.id:
        raise PermissionDeniedError("Only the requester can cancel a request")
    if req.status != AccessRequestStatus.PENDING:
        raise ConflictError(f"Request is already {req.status.value}")
    req.status = AccessRequestStatus.CANCELLED
    record_audit(session, user, "access.cancel", "access_request", req.id)
    await session.commit()
    await session.refresh(req)
    return _out(req, user)


@router.get("/datasets/{dataset_id}/access")
async def dataset_grants(
    dataset_id: uuid.UUID, session: SessionDep, user: CurrentUser
) -> list[AccessRequestOut]:
    """Active grants for a dataset (who currently has access)."""
    await dataset_service.get_dataset_or_404(session, dataset_id)
    now = datetime.now(UTC)
    rows = (
        (
            await session.scalars(
                select(AccessRequest)
                .where(
                    AccessRequest.dataset_id == dataset_id,
                    AccessRequest.status == AccessRequestStatus.APPROVED,
                    or_(AccessRequest.expires_at.is_(None), AccessRequest.expires_at > now),
                )
                .order_by(AccessRequest.decided_at.desc())
            )
        )
        .unique()
        .all()
    )
    return [_out(r, user) for r in rows]
