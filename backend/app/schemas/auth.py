import uuid
from datetime import datetime

from pydantic import BaseModel, EmailStr, Field

from app.models.enums import Role
from app.schemas.common import ORMModel, TeamRef


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=200)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"  # noqa: S105
    expires_in: int


class UserOut(ORMModel):
    id: uuid.UUID
    email: str
    full_name: str
    role: Role
    team: TeamRef | None
    is_active: bool
    last_login_at: datetime | None
    created_at: datetime


class UserUpdate(BaseModel):
    role: Role | None = None
    team_id: uuid.UUID | None = None
    is_active: bool | None = None


class TeamOut(TeamRef):
    description: str
    slack_channel: str | None
    dataset_count: int = 0
    member_count: int = 0
