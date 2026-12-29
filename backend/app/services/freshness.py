from datetime import UTC, datetime, timedelta

from app.models.enums import FreshnessStatus, UpdateFrequency

# How long after the expected refresh a dataset is still considered fresh.
FRESHNESS_SLA: dict[UpdateFrequency, timedelta | None] = {
    UpdateFrequency.REALTIME: timedelta(hours=1),
    UpdateFrequency.HOURLY: timedelta(hours=3),
    UpdateFrequency.DAILY: timedelta(hours=36),
    UpdateFrequency.WEEKLY: timedelta(days=8),
    UpdateFrequency.MONTHLY: timedelta(days=33),
    UpdateFrequency.AD_HOC: None,
}


def freshness_status(
    frequency: UpdateFrequency, last_refreshed_at: datetime | None, *, now: datetime | None = None
) -> FreshnessStatus:
    if last_refreshed_at is None:
        return FreshnessStatus.UNKNOWN
    sla = FRESHNESS_SLA[frequency]
    if sla is None:
        return FreshnessStatus.FRESH
    current = now or datetime.now(UTC)
    return FreshnessStatus.FRESH if current - last_refreshed_at <= sla else FreshnessStatus.STALE
