"""Per-user resources: saved searches (with alerts) and notifications."""

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select, update

from app.core.deps import CurrentUser, SessionDep
from app.core.errors import NotFoundError
from app.models import Notification, SavedSearch
from app.schemas.common import ORMModel
from app.services.alerts import search_link
from app.services.search import FACETS

router = APIRouter(tags=["me"])


class SavedSearchIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    query: str = Field(default="", max_length=255)
    filters: dict[str, list[str]] = Field(default_factory=dict)
    alert_enabled: bool = False

    @field_validator("filters")
    @classmethod
    def known_facets(cls, value: dict[str, list[str]]) -> dict[str, list[str]]:
        unknown = set(value) - set(FACETS)
        if unknown:
            raise ValueError(f"Unknown filters: {', '.join(sorted(unknown))}")
        return {k: v for k, v in value.items() if v}


class SavedSearchPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    alert_enabled: bool | None = None


class SavedSearchOut(ORMModel):
    id: uuid.UUID
    name: str
    query: str
    filters: dict[str, list[str]]
    alert_enabled: bool
    last_checked_at: datetime | None
    last_match_count: int
    created_at: datetime
    link: str = ""


class NotificationOut(ORMModel):
    id: uuid.UUID
    kind: str
    title: str
    body: str
    link: str | None
    read_at: datetime | None
    created_at: datetime


def _saved_out(s: SavedSearch) -> SavedSearchOut:
    out = SavedSearchOut.model_validate(s)
    out.link = search_link(s)
    return out


async def _get_saved(session: SessionDep, saved_id: uuid.UUID, user: CurrentUser) -> SavedSearch:
    saved = await session.get(SavedSearch, saved_id)
    if saved is None or saved.user_id != user.id:
        raise NotFoundError("Saved search not found")
    return saved


@router.get("/saved-searches")
async def list_saved(session: SessionDep, user: CurrentUser) -> list[SavedSearchOut]:
    rows = (
        await session.scalars(
            select(SavedSearch)
            .where(SavedSearch.user_id == user.id)
            .order_by(SavedSearch.created_at.desc())
        )
    ).all()
    return [_saved_out(s) for s in rows]


@router.post("/saved-searches", status_code=201)
async def create_saved(
    body: SavedSearchIn, session: SessionDep, user: CurrentUser
) -> SavedSearchOut:
    saved = SavedSearch(user_id=user.id, last_checked_at=datetime.now(UTC), **body.model_dump())
    session.add(saved)
    await session.commit()
    await session.refresh(saved)
    return _saved_out(saved)


@router.patch("/saved-searches/{saved_id}")
async def patch_saved(
    saved_id: uuid.UUID, body: SavedSearchPatch, session: SessionDep, user: CurrentUser
) -> SavedSearchOut:
    saved = await _get_saved(session, saved_id, user)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(saved, k, v)
    if body.alert_enabled:
        saved.last_checked_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(saved)
    return _saved_out(saved)


@router.delete("/saved-searches/{saved_id}", status_code=204)
async def delete_saved(saved_id: uuid.UUID, session: SessionDep, user: CurrentUser) -> Response:
    await session.delete(await _get_saved(session, saved_id, user))
    await session.commit()
    return Response(status_code=204)


@router.get("/notifications")
async def list_notifications(
    session: SessionDep,
    user: CurrentUser,
    unread_only: bool = False,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> list[NotificationOut]:
    stmt = select(Notification).where(Notification.user_id == user.id)
    if unread_only:
        stmt = stmt.where(Notification.read_at.is_(None))
    rows = (await session.scalars(stmt.order_by(Notification.created_at.desc()).limit(limit))).all()
    return [NotificationOut.model_validate(n) for n in rows]


@router.get("/notifications/unread-count")
async def unread_count(session: SessionDep, user: CurrentUser) -> dict[str, int]:
    n = await session.scalar(
        select(func.count())
        .select_from(Notification)
        .where(Notification.user_id == user.id, Notification.read_at.is_(None))
    )
    return {"count": n or 0}


@router.post("/notifications/{notification_id}/read", status_code=204)
async def mark_read(notification_id: uuid.UUID, session: SessionDep, user: CurrentUser) -> Response:
    n = await session.get(Notification, notification_id)
    if n is None or n.user_id != user.id:
        raise NotFoundError("Notification not found")
    n.read_at = n.read_at or datetime.now(UTC)
    await session.commit()
    return Response(status_code=204)


@router.post("/notifications/read-all", status_code=204)
async def mark_all_read(session: SessionDep, user: CurrentUser) -> Response:
    await session.execute(
        update(Notification)
        .where(Notification.user_id == user.id, Notification.read_at.is_(None))
        .values(read_at=datetime.now(UTC))
    )
    await session.commit()
    return Response(status_code=204)
