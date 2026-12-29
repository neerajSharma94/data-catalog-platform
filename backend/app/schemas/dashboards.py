import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, HttpUrl

from app.models.enums import TileType
from app.schemas.common import ORMModel, UserRef


class ChartConfig(BaseModel):
    kind: Literal["chart"] = "chart"
    dataset_ids: list[uuid.UUID] = Field(min_length=1, max_length=5)
    metric: Literal["row_count", "freshness_lag_hours"] = "row_count"
    days: int = Field(default=30, ge=7, le=180)
    chart: Literal["line", "area", "bar"] = "line"


class StatConfig(BaseModel):
    kind: Literal["stat"] = "stat"
    stat: Literal[
        "datasets",
        "certified",
        "with_pii",
        "stale",
        "failing_quality",
        "lineage_edges",
        "row_count",
    ]
    dataset_id: uuid.UUID | None = None


class LinkConfig(BaseModel):
    kind: Literal["link"] = "link"
    url: HttpUrl
    description: str = Field(default="", max_length=300)


class MarkdownConfig(BaseModel):
    kind: Literal["markdown"] = "markdown"
    body: str = Field(max_length=5000)


TileConfig = Annotated[
    ChartConfig | StatConfig | LinkConfig | MarkdownConfig, Field(discriminator="kind")
]


class LayoutItem(BaseModel):
    i: str = Field(max_length=64)
    x: int = Field(ge=0, le=48)
    y: int = Field(ge=0, le=10_000)
    w: int = Field(ge=1, le=48)
    h: int = Field(ge=1, le=100)


class Layouts(BaseModel):
    lg: list[LayoutItem] = Field(default_factory=list, max_length=100)
    md: list[LayoutItem] | None = Field(default=None, max_length=100)
    sm: list[LayoutItem] | None = Field(default=None, max_length=100)


class TileCreate(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    config: TileConfig
    w: int = Field(default=6, ge=1, le=12)
    h: int = Field(default=4, ge=1, le=20)


class TileUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    config: TileConfig | None = None


class TileOut(ORMModel):
    id: uuid.UUID
    tile_type: TileType
    title: str
    config: dict[str, object]


class DashboardCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    is_shared: bool = False


class DashboardUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    is_shared: bool | None = None


class DashboardSummary(BaseModel):
    id: uuid.UUID
    name: str
    description: str
    is_shared: bool
    owner: UserRef
    tile_count: int
    updated_at: datetime
    is_owner: bool


class DashboardOut(DashboardSummary):
    tiles: list[TileOut]
    layout: Layouts
    has_personal_layout: bool
    can_edit: bool


class SeriesPoint(BaseModel):
    date: str
    value: float


class MetricSeries(BaseModel):
    dataset_id: uuid.UUID
    title: str
    urn: str
    points: list[SeriesPoint]
