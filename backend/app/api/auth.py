import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel
from sqlalchemy import select, update

from app.core.config import get_settings
from app.core.deps import CurrentUser, SessionDep
from app.core.errors import AppError, AuthError
from app.core.security import (
    create_access_token,
    hash_refresh_token,
    new_refresh_token,
    verify_password,
)
from app.models import RefreshToken, User
from app.schemas.auth import LoginRequest, UserOut
from app.services.audit import record_audit

router = APIRouter(prefix="/auth", tags=["auth"])

LOGIN_WINDOW_SECONDS = 300
LOGIN_MAX_ATTEMPTS = 10


class RateLimitedError(AppError):
    status_code = 429
    code = "rate_limited"


class SessionResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"  # noqa: S105
    expires_in: int
    user: UserOut


async def _check_rate_limit(request: Request, email: str) -> None:
    redis = getattr(request.app.state, "arq", None)
    if redis is None:
        return
    client_ip = request.client.host if request.client else "unknown"
    key = f"ratelimit:login:{email.lower()}:{client_ip}"
    try:
        attempts = await redis.incr(key)
        if attempts == 1:
            await redis.expire(key, LOGIN_WINDOW_SECONDS)
    except Exception:
        return
    if attempts > LOGIN_MAX_ATTEMPTS:
        raise RateLimitedError("Too many login attempts. Try again in a few minutes.")


def _set_refresh_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        settings.refresh_cookie_name,
        token,
        max_age=settings.refresh_token_ttl_days * 86400,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/api/auth",
    )


async def _issue_session(
    session: SessionDep,
    response: Response,
    user: User,
    family_id: uuid.UUID,
    user_agent: str | None,
) -> SessionResponse:
    settings = get_settings()
    plaintext, digest = new_refresh_token()
    token = RefreshToken(
        user_id=user.id,
        family_id=family_id,
        token_hash=digest,
        expires_at=datetime.now(UTC) + timedelta(days=settings.refresh_token_ttl_days),
        user_agent=(user_agent or "")[:255],
    )
    session.add(token)
    await session.flush()
    _set_refresh_cookie(response, plaintext)
    return SessionResponse(
        access_token=create_access_token(user.id, user.role),
        expires_in=settings.access_token_ttl_minutes * 60,
        user=UserOut.model_validate(user),
    )


@router.post("/login")
async def login(
    body: LoginRequest, request: Request, response: Response, session: SessionDep
) -> SessionResponse:
    await _check_rate_limit(request, body.email)
    user = await session.scalar(select(User).where(User.email == body.email.lower()))
    if user is None or not verify_password(body.password, user.hashed_password):
        raise AuthError("Invalid email or password")
    if not user.is_active:
        raise AuthError("Account disabled")
    user.last_login_at = datetime.now(UTC)
    result = await _issue_session(
        session, response, user, uuid.uuid4(), request.headers.get("user-agent")
    )
    record_audit(session, user, "auth.login", "user", user.id)
    await session.commit()
    return result


@router.post("/refresh")
async def refresh(request: Request, response: Response, session: SessionDep) -> SessionResponse:
    settings = get_settings()
    raw = request.cookies.get(settings.refresh_cookie_name)
    if not raw:
        raise AuthError("No refresh token")
    token = await session.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == hash_refresh_token(raw))
    )
    now = datetime.now(UTC)
    if token is None:
        raise AuthError("Invalid refresh token")
    if token.revoked_at is not None:
        # A rotated token was presented again: assume theft and kill the whole family.
        await session.execute(
            update(RefreshToken)
            .where(RefreshToken.family_id == token.family_id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        record_audit(session, None, "auth.refresh_reuse_detected", "user", token.user_id)
        await session.commit()
        response.delete_cookie(settings.refresh_cookie_name, path="/api/auth")
        raise AuthError("Refresh token reuse detected; please sign in again")
    if token.expires_at <= now:
        raise AuthError("Refresh token expired")
    user = await session.get(User, token.user_id)
    if user is None or not user.is_active:
        raise AuthError("User inactive or not found")

    result = await _issue_session(
        session, response, user, token.family_id, request.headers.get("user-agent")
    )
    new_id = await session.scalar(
        select(RefreshToken.id)
        .where(RefreshToken.family_id == token.family_id, RefreshToken.revoked_at.is_(None))
        .where(RefreshToken.id != token.id)
        .order_by(RefreshToken.created_at.desc())
        .limit(1)
    )
    token.revoked_at = now
    token.replaced_by_id = new_id
    await session.commit()
    return result


@router.post("/logout", status_code=204)
async def logout(request: Request, response: Response, session: SessionDep) -> Response:
    settings = get_settings()
    raw = request.cookies.get(settings.refresh_cookie_name)
    if raw:
        token = await session.scalar(
            select(RefreshToken).where(RefreshToken.token_hash == hash_refresh_token(raw))
        )
        if token is not None:
            await session.execute(
                update(RefreshToken)
                .where(RefreshToken.family_id == token.family_id, RefreshToken.revoked_at.is_(None))
                .values(revoked_at=datetime.now(UTC))
            )
            await session.commit()
    response.status_code = 204
    response.delete_cookie(settings.refresh_cookie_name, path="/api/auth")
    return response


@router.get("/me")
async def me(user: CurrentUser) -> UserOut:
    return UserOut.model_validate(user)
