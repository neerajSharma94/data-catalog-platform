import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest

from app.core.config import get_settings
from app.core.security import (
    TokenError,
    create_access_token,
    decode_access_token,
    hash_password,
    hash_refresh_token,
    new_refresh_token,
    role_at_least,
    verify_password,
)
from app.models import Dataset, User
from app.models.enums import Role
from app.services import permissions


def test_password_hash_roundtrip() -> None:
    hashed = hash_password("s3cret-pass")
    assert hashed != "s3cret-pass"
    assert verify_password("s3cret-pass", hashed)
    assert not verify_password("wrong", hashed)


def test_access_token_roundtrip() -> None:
    uid = uuid.uuid4()
    payload = decode_access_token(create_access_token(uid, Role.STEWARD))
    assert payload["sub"] == str(uid)
    assert payload["role"] == "steward"
    assert payload["type"] == "access"


def test_expired_access_token_rejected() -> None:
    token = create_access_token(
        uuid.uuid4(), Role.VIEWER, now=datetime.now(UTC) - timedelta(hours=2)
    )
    with pytest.raises(TokenError, match="expired"):
        decode_access_token(token)


def test_token_with_wrong_type_rejected() -> None:
    settings = get_settings()
    token = jwt.encode(
        {
            "sub": str(uuid.uuid4()),
            "type": "refresh",
            "exp": datetime.now(UTC) + timedelta(minutes=5),
        },
        settings.jwt_secret.get_secret_value(),
        algorithm="HS256",
    )
    with pytest.raises(TokenError, match="Wrong token type"):
        decode_access_token(token)


def test_token_signed_with_other_key_rejected() -> None:
    token = jwt.encode(
        {"sub": "x", "type": "access", "exp": datetime.now(UTC) + timedelta(minutes=5)},
        "another-secret-another-secret-another",
        algorithm="HS256",
    )
    with pytest.raises(TokenError, match="Invalid"):
        decode_access_token(token)


def test_refresh_tokens_are_random_and_hashed() -> None:
    a, a_hash = new_refresh_token()
    b, _ = new_refresh_token()
    assert a != b
    assert len(a) >= 48
    assert a_hash == hash_refresh_token(a) != a


@pytest.mark.parametrize(
    ("role", "minimum", "expected"),
    [
        (Role.VIEWER, Role.VIEWER, True),
        (Role.VIEWER, Role.STEWARD, False),
        (Role.STEWARD, Role.STEWARD, True),
        (Role.STEWARD, Role.ADMIN, False),
        (Role.ADMIN, Role.STEWARD, True),
    ],
)
def test_role_ordering(role: Role, minimum: Role, expected: bool) -> None:
    assert role_at_least(role, minimum) is expected


def _user(role: Role, team: uuid.UUID | None) -> User:
    return User(id=uuid.uuid4(), role=role, team_id=team, email="x@example.com", full_name="X")


def test_dataset_management_is_scoped_to_owning_team() -> None:
    team_a, team_b = uuid.uuid4(), uuid.uuid4()
    ds = Dataset(owner_team_id=team_a)
    assert permissions.can_manage_dataset(_user(Role.STEWARD, team_a), ds)
    assert not permissions.can_manage_dataset(_user(Role.STEWARD, team_b), ds)
    assert not permissions.can_manage_dataset(_user(Role.VIEWER, team_a), ds)
    assert permissions.can_manage_dataset(_user(Role.ADMIN, None), ds)


def test_only_stewards_and_admins_create_or_ingest() -> None:
    assert not permissions.can_create_dataset(_user(Role.VIEWER, None))
    assert permissions.can_create_dataset(_user(Role.STEWARD, None))
    assert permissions.can_run_ingestion(_user(Role.ADMIN, None))
    assert not permissions.can_run_ingestion(_user(Role.VIEWER, None))
