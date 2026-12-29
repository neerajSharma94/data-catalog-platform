import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.errors import AuthError, PermissionDeniedError
from app.core.security import TokenError, decode_access_token, role_at_least
from app.models import User
from app.models.enums import Role

bearer = HTTPBearer(auto_error=False)

SessionDep = Annotated[AsyncSession, Depends(get_session)]


async def get_current_user(
    session: SessionDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> User:
    if credentials is None:
        raise AuthError("Not authenticated")
    try:
        payload = decode_access_token(credentials.credentials)
    except TokenError as exc:
        raise AuthError(str(exc)) from exc
    user = await session.get(User, uuid.UUID(payload["sub"]))
    if user is None or not user.is_active:
        raise AuthError("User inactive or not found")
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


def require_role(minimum: Role) -> Callable[[User], Awaitable[User]]:
    async def checker(user: CurrentUser) -> User:
        if not role_at_least(user.role, minimum):
            raise PermissionDeniedError(f"Requires role '{minimum.value}' or higher")
        return user

    return checker


StewardUser = Annotated[User, Depends(require_role(Role.STEWARD))]
AdminUser = Annotated[User, Depends(require_role(Role.ADMIN))]
