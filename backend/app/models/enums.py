from enum import StrEnum

import sqlalchemy as sa


class Role(StrEnum):
    VIEWER = "viewer"
    STEWARD = "steward"
    ADMIN = "admin"


class UpdateFrequency(StrEnum):
    REALTIME = "realtime"
    HOURLY = "hourly"
    DAILY = "daily"
    WEEKLY = "weekly"
    MONTHLY = "monthly"
    AD_HOC = "ad_hoc"


class DatasetType(StrEnum):
    TABLE = "table"
    VIEW = "view"
    STREAM = "stream"
    FILE = "file"
    API = "api"
    MODEL = "model"


class QualityStatus(StrEnum):
    HEALTHY = "healthy"
    WARNING = "warning"
    FAILING = "failing"
    UNKNOWN = "unknown"


class FreshnessStatus(StrEnum):
    FRESH = "fresh"
    STALE = "stale"
    UNKNOWN = "unknown"


class JobStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class JobKind(StrEnum):
    POSTGRES = "postgres"
    MANIFEST = "manifest"
    REINDEX = "reindex"


class AccessLevel(StrEnum):
    READ = "read"
    WRITE = "write"


class AccessRequestStatus(StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    DENIED = "denied"
    CANCELLED = "cancelled"


class TileType(StrEnum):
    CHART = "chart"
    STAT = "stat"
    LINK = "link"
    MARKDOWN = "markdown"


class CheckType(StrEnum):
    FRESHNESS = "freshness"
    ROW_COUNT_MIN = "row_count_min"
    ROW_COUNT_CHANGE = "row_count_change"
    NULL_RATE = "null_rate"
    SCHEMA_DRIFT = "schema_drift"


class CheckStatus(StrEnum):
    PASS = "pass"  # noqa: S105 - not a password
    WARN = "warn"
    FAIL = "fail"
    ERROR = "error"


class Severity(StrEnum):
    WARNING = "warning"
    CRITICAL = "critical"


def str_enum(enum_cls: type[StrEnum], length: int = 24) -> sa.Enum:
    """Store enums as VARCHAR values (not names) - easy to evolve without ALTER TYPE."""
    return sa.Enum(
        enum_cls,
        native_enum=False,
        length=length,
        values_callable=lambda e: [m.value for m in e],
        validate_strings=True,
    )
