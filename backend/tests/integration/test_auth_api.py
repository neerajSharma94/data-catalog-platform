from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, RefreshToken
from app.models.enums import Role
from tests.conftest import PASSWORD, UserFactory, auth

COOKIE = "dcp_refresh"


async def login(client: AsyncClient, email: str, password: str = PASSWORD) -> dict:
    res = await client.post("/api/auth/login", json={"email": email, "password": password})
    assert res.status_code == 200, res.text
    return res.json()


async def test_login_returns_access_token_and_sets_httponly_refresh_cookie(
    client: AsyncClient, make_user: UserFactory
) -> None:
    user = await make_user(Role.STEWARD)
    res = await client.post("/api/auth/login", json={"email": user.email, "password": PASSWORD})
    assert res.status_code == 200
    body = res.json()
    assert body["token_type"] == "bearer"
    assert body["user"]["role"] == "steward"
    set_cookie = res.headers["set-cookie"]
    assert f"{COOKIE}=" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "Path=/api/auth" in set_cookie

    me = await client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {body['access_token']}"}
    )
    assert me.json()["email"] == user.email


async def test_login_rejects_bad_password_and_inactive_user(
    client: AsyncClient, make_user: UserFactory, session: AsyncSession
) -> None:
    user = await make_user()
    res = await client.post("/api/auth/login", json={"email": user.email, "password": "nope"})
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "unauthorized"

    user.is_active = False
    await session.commit()
    res = await client.post("/api/auth/login", json={"email": user.email, "password": PASSWORD})
    assert res.status_code == 401


async def test_requests_without_valid_token_are_rejected(client: AsyncClient) -> None:
    assert (await client.get("/api/datasets")).status_code == 401
    res = await client.get("/api/datasets", headers={"Authorization": "Bearer garbage"})
    assert res.status_code == 401
    assert res.headers["www-authenticate"] == "Bearer"


async def test_refresh_rotates_token(
    client: AsyncClient, make_user: UserFactory, session: AsyncSession
) -> None:
    user = await make_user()
    await login(client, user.email)
    first = client.cookies.get(COOKIE)

    res = await client.post("/api/auth/refresh")
    assert res.status_code == 200
    assert res.json()["access_token"]
    second = client.cookies.get(COOKIE)
    assert second and second != first

    tokens = (
        await session.scalars(select(RefreshToken).where(RefreshToken.user_id == user.id))
    ).all()
    assert len(tokens) == 2
    assert len({t.family_id for t in tokens}) == 1
    revoked = [t for t in tokens if t.revoked_at is not None]
    assert len(revoked) == 1 and revoked[0].replaced_by_id is not None


async def test_refresh_token_reuse_revokes_the_whole_family(
    client: AsyncClient, make_user: UserFactory, session: AsyncSession
) -> None:
    user = await make_user()
    await login(client, user.email)
    stolen = client.cookies.get(COOKIE)
    assert (await client.post("/api/auth/refresh")).status_code == 200  # legit rotation

    client.cookies.clear()
    client.cookies.set(COOKIE, stolen, path="/api/auth")  # attacker replays the old token
    res = await client.post("/api/auth/refresh")
    assert res.status_code == 401
    assert "reuse" in res.json()["error"]["message"]

    active = await session.scalar(
        select(func.count())
        .select_from(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
    )
    assert active == 0
    audit = await session.scalar(
        select(AuditLog).where(AuditLog.action == "auth.refresh_reuse_detected")
    )
    assert audit is not None


async def test_logout_revokes_refresh_token(client: AsyncClient, make_user: UserFactory) -> None:
    user = await make_user()
    await login(client, user.email)
    token = client.cookies.get(COOKIE)
    assert (await client.post("/api/auth/logout")).status_code == 204
    client.cookies.set(COOKIE, token, path="/api/auth")
    assert (await client.post("/api/auth/refresh")).status_code == 401


async def test_login_is_rate_limited(client: AsyncClient, make_user: UserFactory) -> None:
    user = await make_user()
    codes = [
        (
            await client.post("/api/auth/login", json={"email": user.email, "password": "wrong"})
        ).status_code
        for _ in range(11)
    ]
    assert codes[:10] == [401] * 10
    assert codes[10] == 429


async def test_role_guards(client: AsyncClient, make_user: UserFactory) -> None:
    viewer = await make_user(Role.VIEWER)
    admin = await make_user(Role.ADMIN)
    assert (await client.get("/api/users", headers=auth(viewer))).status_code == 403
    assert (await client.get("/api/users", headers=auth(admin))).status_code == 200
    assert (await client.get("/api/audit", headers=auth(viewer))).status_code == 403


async def test_admin_cannot_demote_self_but_can_change_others(
    client: AsyncClient, make_user: UserFactory
) -> None:
    admin = await make_user(Role.ADMIN)
    viewer = await make_user(Role.VIEWER)
    res = await client.patch(f"/api/users/{admin.id}", json={"role": "viewer"}, headers=auth(admin))
    assert res.status_code == 422
    res = await client.patch(
        f"/api/users/{viewer.id}", json={"role": "steward"}, headers=auth(admin)
    )
    assert res.status_code == 200
    assert res.json()["role"] == "steward"
