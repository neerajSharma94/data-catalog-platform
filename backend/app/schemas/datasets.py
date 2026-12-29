import re
import uuid
from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, Field, field_validator

from app.models.enums import (
    DatasetType,
    FreshnessStatus,
    QualityStatus,
    UpdateFrequency,
)
from app.schemas.common import ORMModel, TeamRef, UserRef

_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_\-]*$")
_TAG = re.compile(r"^[a-z0-9][a-z0-9\-]{0,47}$")


class ColumnIn(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    data_type: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=2000)
    is_pii: bool = False
    pii_category: str | None = Field(default=None, max_length=40)
    nullable: bool = True
    is_primary_key: bool = False


class ColumnOut(ColumnIn, ORMModel):
    id: uuid.UUID
    ordinal: int


class _DatasetFields(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=20_000)
    domain: str = Field(min_length=1, max_length=64)
    tags: list[str] = Field(default_factory=list, max_length=20)
    dataset_type: DatasetType = DatasetType.TABLE
    update_frequency: UpdateFrequency = UpdateFrequency.DAILY

    @field_validator("tags")
    @classmethod
    def normalise_tags(cls, tags: list[str]) -> list[str]:
        out: list[str] = []
        for raw in tags:
            tag = raw.strip().lower().replace(" ", "-")
            if not _TAG.match(tag):
                raise ValueError(f"Invalid tag '{raw}': use lowercase letters, digits and dashes")
            if tag not in out:
                out.append(tag)
        return out

    @field_validator("domain")
    @classmethod
    def normalise_domain(cls, domain: str) -> str:
        return domain.strip().lower()


class DatasetCreate(_DatasetFields):
    name: str = Field(min_length=1, max_length=160)
    source_system: str = Field(min_length=1, max_length=80)
    owner_team_id: uuid.UUID
    columns: list[ColumnIn] = Field(default_factory=list, max_length=500)

    @field_validator("name", "source_system")
    @classmethod
    def identifier(cls, value: str) -> str:
        if not _IDENT.match(value):
            raise ValueError("Must be an identifier (letters, digits, underscores, dashes)")
        return value


class DatasetUpdate(BaseModel):
    """Partial update with optimistic concurrency: `expected_version` must match."""

    expected_version: int
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=20_000)
    domain: str | None = Field(default=None, min_length=1, max_length=64)
    tags: list[str] | None = Field(default=None, max_length=20)
    dataset_type: DatasetType | None = None
    update_frequency: UpdateFrequency | None = None
    owner_team_id: uuid.UUID | None = None
    columns: list[ColumnIn] | None = Field(default=None, max_length=500)

    @field_validator("tags")
    @classmethod
    def normalise_tags(cls, tags: list[str] | None) -> list[str] | None:
        return None if tags is None else _DatasetFields.normalise_tags(tags)


class DatasetPermissions(BaseModel):
    can_edit: bool
    can_certify: bool
    can_delete: bool


class DatasetSummary(ORMModel):
    id: uuid.UUID
    urn: str
    name: str
    title: str
    domain: str
    owner_team: TeamRef
    tags: list[str]
    dataset_type: DatasetType
    source_system: str
    update_frequency: UpdateFrequency
    quality_status: QualityStatus
    freshness_status: FreshnessStatus
    certified: bool
    has_pii: bool
    row_count: int | None
    last_refreshed_at: datetime | None
    updated_at: datetime


class DatasetOut(DatasetSummary):
    description: str
    version: int
    certified_at: datetime | None
    certified_by: UserRef | None
    columns: list[ColumnOut]
    created_at: datetime
    permissions: DatasetPermissions
    upstream_count: int = 0
    downstream_count: int = 0
    open_access_request: bool = False


class FieldChange(BaseModel):
    field: str
    old: Any = None
    new: Any = None


class DatasetVersionOut(ORMModel):
    id: uuid.UUID
    version: int
    change_type: str
    summary: str
    changes: list[FieldChange]
    changed_by: UserRef | None
    changed_at: datetime


class CertifyRequest(BaseModel):
    certified: bool
    note: str | None = Field(default=None, max_length=500)


class MetricPoint(ORMModel):
    observed_on: date
    row_count: int
    freshness_lag_hours: float


class OverviewStats(BaseModel):
    datasets: int
    certified: int
    with_pii: int
    stale: int
    failing_quality: int
    domains: list[dict[str, Any]]
    recently_updated: list[DatasetSummary]
    pending_access_requests: int
    lineage_edges: int
