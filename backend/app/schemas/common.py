import uuid

from pydantic import BaseModel, ConfigDict


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Page[T](BaseModel):
    items: list[T]
    total: int
    page: int
    size: int


class TeamRef(ORMModel):
    id: uuid.UUID
    slug: str
    name: str


class UserRef(ORMModel):
    id: uuid.UUID
    full_name: str
    email: str


class Message(BaseModel):
    message: str
