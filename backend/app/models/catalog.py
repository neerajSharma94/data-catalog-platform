import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import Base, TimestampMixin
from app.models.auth import Team, User
from app.models.enums import (
    DatasetType,
    FreshnessStatus,
    QualityStatus,
    UpdateFrequency,
    str_enum,
)
from app.services.freshness import freshness_status


class Dataset(Base, TimestampMixin):
    __tablename__ = "datasets"
    __table_args__ = (
        Index("ix_datasets_tags", "tags", postgresql_using="gin"),
        Index("ix_datasets_domain", "domain"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # Stable, human readable identifier: <source_system>.<schema>.<name>
    urn: Mapped[str] = mapped_column(String(255), unique=True)
    name: Mapped[str] = mapped_column(String(160))
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    domain: Mapped[str] = mapped_column(String(64))
    owner_team_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("teams.id"), index=True)
    tags: Mapped[list[str]] = mapped_column(ARRAY(String(48)), default=list)
    dataset_type: Mapped[DatasetType] = mapped_column(
        str_enum(DatasetType), default=DatasetType.TABLE
    )
    source_system: Mapped[str] = mapped_column(String(80))
    update_frequency: Mapped[UpdateFrequency] = mapped_column(
        str_enum(UpdateFrequency), default=UpdateFrequency.DAILY
    )
    quality_status: Mapped[QualityStatus] = mapped_column(
        str_enum(QualityStatus), default=QualityStatus.UNKNOWN
    )
    last_refreshed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    row_count: Mapped[int | None] = mapped_column(BigInteger)
    certified: Mapped[bool] = mapped_column(Boolean, default=False)
    certified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    certified_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    updated_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    ingestion_job_id: Mapped[uuid.UUID | None] = mapped_column()

    owner_team: Mapped[Team] = relationship(lazy="joined")
    certified_by: Mapped[User | None] = relationship(foreign_keys=[certified_by_id])
    columns: Mapped[list["DatasetColumn"]] = relationship(
        back_populates="dataset",
        cascade="all, delete-orphan",
        order_by="DatasetColumn.ordinal",
        lazy="selectin",
    )

    @property
    def has_pii(self) -> bool:
        return any(c.is_pii for c in self.columns)

    @property
    def freshness_status(self) -> FreshnessStatus:
        return freshness_status(self.update_frequency, self.last_refreshed_at)


class DatasetColumn(Base):
    __tablename__ = "dataset_columns"
    __table_args__ = (UniqueConstraint("dataset_id", "name"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    dataset_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("datasets.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(128))
    data_type: Mapped[str] = mapped_column(String(64))
    description: Mapped[str] = mapped_column(Text, default="")
    is_pii: Mapped[bool] = mapped_column(Boolean, default=False)
    pii_category: Mapped[str | None] = mapped_column(String(40))
    nullable: Mapped[bool] = mapped_column(Boolean, default=True)
    is_primary_key: Mapped[bool] = mapped_column(Boolean, default=False)
    ordinal: Mapped[int] = mapped_column(Integer, default=0)

    dataset: Mapped[Dataset] = relationship(back_populates="columns")


class DatasetVersion(Base):
    """Append-only change history. `changes` holds a field-level diff, `snapshot`
    the full document after the change, so any version can be inspected or restored."""

    __tablename__ = "dataset_versions"
    __table_args__ = (UniqueConstraint("dataset_id", "version"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    dataset_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("datasets.id", ondelete="CASCADE"), index=True
    )
    version: Mapped[int] = mapped_column(Integer)
    change_type: Mapped[str] = mapped_column(String(32))
    summary: Mapped[str] = mapped_column(String(255), default="")
    changes: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list)
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB)
    changed_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    changed_by: Mapped[User | None] = relationship(lazy="joined")


class LineageEdge(Base):
    __tablename__ = "lineage_edges"
    __table_args__ = (
        UniqueConstraint("upstream_id", "downstream_id"),
        CheckConstraint("upstream_id <> downstream_id", name="no_self_loop"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    upstream_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("datasets.id", ondelete="CASCADE"), index=True
    )
    downstream_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("datasets.id", ondelete="CASCADE"), index=True
    )
    transformation: Mapped[str] = mapped_column(String(200), default="")
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    column_mappings: Mapped[list["ColumnLineage"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin"
    )


class ColumnLineage(Base):
    """Column-level lineage: which upstream column(s) feed a downstream column."""

    __tablename__ = "column_lineage"
    __table_args__ = (UniqueConstraint("edge_id", "upstream_column", "downstream_column"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    edge_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("lineage_edges.id", ondelete="CASCADE"), index=True
    )
    upstream_column: Mapped[str] = mapped_column(String(128))
    downstream_column: Mapped[str] = mapped_column(String(128))
    transform: Mapped[str] = mapped_column(String(120), default="")


class DatasetMetric(Base):
    """Daily observations used for dashboards and quality checks."""

    __tablename__ = "dataset_metrics"
    __table_args__ = (UniqueConstraint("dataset_id", "observed_on"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    dataset_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("datasets.id", ondelete="CASCADE"), index=True
    )
    observed_on: Mapped[date] = mapped_column(Date)
    row_count: Mapped[int] = mapped_column(BigInteger)
    freshness_lag_hours: Mapped[float] = mapped_column(Float)
    null_rates: Mapped[dict[str, float]] = mapped_column(JSONB, default=dict)


class SearchOutbox(Base):
    """Transactional outbox: written in the same transaction as the catalogue change,
    drained by the worker into OpenSearch. Guarantees the index converges even if the
    API crashes after commit or OpenSearch is briefly unavailable."""

    __tablename__ = "search_outbox"
    __table_args__ = (
        Index(
            "ix_search_outbox_pending",
            "id",
            postgresql_where="processed_at IS NULL",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    dataset_id: Mapped[uuid.UUID] = mapped_column()
    op: Mapped[str] = mapped_column(String(10))  # upsert | delete
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str | None] = mapped_column(Text)
