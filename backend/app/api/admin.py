import uuid
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Query
from pydantic import BaseModel
from sqlalchemy import func, select

from app.core.deps import AdminUser, CurrentUser, SessionDep, StewardUser
from app.core.errors import NotFoundError, ValidationFailedError
from app.models import AuditLog, Dataset, Team, User
from app.schemas.auth import TeamOut, UserOut, UserUpdate
from app.schemas.common import Page, UserRef
from app.services.audit import record_audit

router = APIRouter(tags=["admin"])


class AuditOut(BaseModel):
    id: int
    actor: UserRef | None
    action: str
    entity_type: str
    entity_id: str
    details: dict[str, Any]
    created_at: datetime

    model_config = {"from_attributes": True}


@router.get("/teams")
async def list_teams(session: SessionDep, _: CurrentUser) -> list[TeamOut]:
    ds_count = (
        select(func.count(Dataset.id))
        .where(Dataset.owner_team_id == Team.id)
        .correlate(Team)
        .scalar_subquery()
    )
    member_count = (
        select(func.count(User.id)).where(User.team_id == Team.id).correlate(Team).scalar_subquery()
    )
    rows = await session.execute(select(Team, ds_count, member_count).order_by(Team.name))
    return [
        TeamOut(
            id=t.id,
            slug=t.slug,
            name=t.name,
            description=t.description,
            slack_channel=t.slack_channel,
            dataset_count=d,
            member_count=m,
        )
        for t, d, m in rows
    ]


@router.get("/users")
async def list_users(session: SessionDep, _: AdminUser) -> list[UserOut]:
    rows = (await session.scalars(select(User).order_by(User.full_name))).all()
    return [UserOut.model_validate(u) for u in rows]


@router.patch("/users/{user_id}")
async def update_user(
    user_id: uuid.UUID, body: UserUpdate, session: SessionDep, admin: AdminUser
) -> UserOut:
    target = await session.get(User, user_id)
    if target is None:
        raise NotFoundError("User not found")
    changes = body.model_dump(exclude_unset=True)
    if target.id == admin.id and ("role" in changes or changes.get("is_active") is False):
        raise ValidationFailedError("You cannot change your own role or deactivate yourself")
    if (
        "team_id" in changes
        and changes["team_id"] is not None
        and await session.get(Team, changes["team_id"]) is None
    ):
        raise NotFoundError("Team not found")
    before = {k: str(getattr(target, k)) for k in changes}
    for k, v in changes.items():
        setattr(target, k, v)
    record_audit(
        session,
        admin,
        "user.update",
        "user",
        target.id,
        {"before": before, "after": {k: str(v) for k, v in changes.items()}},
    )
    await session.commit()
    await session.refresh(target)
    return UserOut.model_validate(target)


@router.get("/audit")
async def audit_log(
    session: SessionDep,
    _: StewardUser,
    action: str | None = None,
    entity_type: str | None = None,
    entity_id: str | None = None,
    actor_id: uuid.UUID | None = None,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=100)] = 50,
) -> Page[AuditOut]:
    stmt = select(AuditLog)
    if action:
        stmt = stmt.where(AuditLog.action.startswith(action))
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
    if entity_id:
        stmt = stmt.where(AuditLog.entity_id == entity_id)
    if actor_id:
        stmt = stmt.where(AuditLog.actor_id == actor_id)
    total = await session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = (
        await session.scalars(
            stmt.order_by(AuditLog.id.desc()).offset((page - 1) * size).limit(size)
        )
    ).all()
    return Page(
        items=[AuditOut.model_validate(r) for r in rows], total=total or 0, page=page, size=size
    )
