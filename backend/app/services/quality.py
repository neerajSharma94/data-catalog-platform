"""Data quality checks evaluated against observed dataset metrics and change history."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Dataset,
    DatasetMetric,
    DatasetVersion,
    Notification,
    QualityCheck,
    QualityCheckRun,
    User,
)
from app.models.enums import CheckStatus, CheckType, QualityStatus, Role, Severity
from app.services.outbox import enqueue_index


@dataclass
class Outcome:
    status: CheckStatus
    observed: float | None
    message: str


def _violation(check: QualityCheck) -> CheckStatus:
    return CheckStatus.FAIL if check.severity == Severity.CRITICAL else CheckStatus.WARN


def evaluate(
    check: QualityCheck,
    dataset: Dataset,
    metrics: list[DatasetMetric],
    recent_versions: list[DatasetVersion],
    now: datetime,
) -> Outcome:
    """Pure evaluation of one check. `metrics` is newest-first."""
    threshold = check.threshold
    match check.check_type:
        case CheckType.FRESHNESS:
            if dataset.last_refreshed_at is None:
                return Outcome(CheckStatus.ERROR, None, "Dataset has never been refreshed")
            lag = (now - dataset.last_refreshed_at).total_seconds() / 3600
            limit = threshold if threshold is not None else 24
            ok = lag <= limit
            return Outcome(
                CheckStatus.PASS if ok else _violation(check),
                round(lag, 2),
                f"Last refresh {lag:.1f}h ago (limit {limit:g}h)",
            )
        case CheckType.ROW_COUNT_MIN:
            if not metrics:
                return Outcome(CheckStatus.ERROR, None, "No row count observations yet")
            rows = metrics[0].row_count
            limit = threshold or 0
            return Outcome(
                CheckStatus.PASS if rows >= limit else _violation(check),
                float(rows),
                f"{rows:,} rows (minimum {limit:,.0f})",
            )
        case CheckType.ROW_COUNT_CHANGE:
            if len(metrics) < 2:
                return Outcome(CheckStatus.ERROR, None, "Need two observations to compare volume")
            current, previous = metrics[0].row_count, metrics[1].row_count
            pct = (
                100.0
                if previous == 0 and current > 0
                else (0.0 if previous == 0 else abs(current - previous) / previous * 100)
            )
            limit = threshold if threshold is not None else 25
            return Outcome(
                CheckStatus.PASS if pct <= limit else _violation(check),
                round(pct, 2),
                f"Volume changed {pct:.1f}% day over day (limit {limit:g}%)",
            )
        case CheckType.NULL_RATE:
            if not check.column_name:
                return Outcome(CheckStatus.ERROR, None, "Null-rate check needs a column")
            if not metrics or check.column_name not in (metrics[0].null_rates or {}):
                return Outcome(
                    CheckStatus.ERROR, None, f"No null-rate profile for {check.column_name}"
                )
            rate = float(metrics[0].null_rates[check.column_name])
            limit = threshold if threshold is not None else 0.0
            return Outcome(
                CheckStatus.PASS if rate <= limit else _violation(check),
                round(rate, 4),
                f"{rate:.2%} nulls in {check.column_name} (limit {limit:.2%})",
            )
        case CheckType.SCHEMA_DRIFT:
            drift = [
                c
                for v in recent_versions
                for c in v.changes
                if c["field"].startswith("columns.")
                and (c["old"] is None or c["new"] is None or c["field"].endswith(".data_type"))
            ]
            return Outcome(
                CheckStatus.PASS if not drift else _violation(check),
                float(len(drift)),
                "No structural schema changes in 24h"
                if not drift
                else f"{len(drift)} structural column change(s) in 24h",
            )


def rollup(statuses: list[CheckStatus]) -> QualityStatus:
    if CheckStatus.FAIL in statuses:
        return QualityStatus.FAILING
    if CheckStatus.WARN in statuses:
        return QualityStatus.WARNING
    if CheckStatus.PASS in statuses:
        return QualityStatus.HEALTHY
    return QualityStatus.UNKNOWN


async def run_checks_for_dataset(
    session: AsyncSession, dataset: Dataset, *, now: datetime | None = None
) -> list[QualityCheckRun]:
    now = now or datetime.now(UTC)
    checks = (
        await session.scalars(
            select(QualityCheck).where(
                QualityCheck.dataset_id == dataset.id, QualityCheck.enabled.is_(True)
            )
        )
    ).all()
    if not checks:
        return []
    metrics = list(
        (
            await session.scalars(
                select(DatasetMetric)
                .where(DatasetMetric.dataset_id == dataset.id)
                .order_by(DatasetMetric.observed_on.desc())
                .limit(2)
            )
        ).all()
    )
    versions = list(
        (
            await session.scalars(
                select(DatasetVersion).where(
                    DatasetVersion.dataset_id == dataset.id,
                    DatasetVersion.changed_at >= now - timedelta(hours=24),
                    DatasetVersion.change_type != "create",
                )
            )
        ).all()
    )
    runs: list[QualityCheckRun] = []
    newly_failing: list[QualityCheck] = []
    for check in checks:
        outcome = evaluate(check, dataset, metrics, versions, now)
        if outcome.status == CheckStatus.FAIL and check.last_status != CheckStatus.FAIL:
            newly_failing.append(check)
        check.last_status = outcome.status
        check.last_run_at = now
        run = QualityCheckRun(
            check_id=check.id,
            dataset_id=dataset.id,
            status=outcome.status,
            observed_value=outcome.observed,
            message=outcome.message,
            ran_at=now,
        )
        session.add(run)
        runs.append(run)

    new_status = rollup([r.status for r in runs])
    if new_status != dataset.quality_status:
        dataset.quality_status = new_status
        enqueue_index(session, [dataset.id])
    if newly_failing:
        await _notify_owners(session, dataset, newly_failing)
    return runs


async def _notify_owners(
    session: AsyncSession, dataset: Dataset, checks: list[QualityCheck]
) -> None:
    stewards = (
        await session.scalars(
            select(User.id).where(
                User.team_id == dataset.owner_team_id, User.role == Role.STEWARD, User.is_active
            )
        )
    ).all()
    names = ", ".join(c.name for c in checks)
    for uid in stewards:
        session.add(
            Notification(
                user_id=uid,
                kind="quality_failure",
                title=f"Quality check failing on {dataset.title}",
                body=f"Newly failing: {names}",
                link=f"/datasets/{dataset.id}?tab=quality",
            )
        )


async def run_all_checks(
    session: AsyncSession, *, dataset_ids: list[uuid.UUID] | None = None
) -> int:
    stmt = select(Dataset).where(
        Dataset.id.in_(select(QualityCheck.dataset_id).where(QualityCheck.enabled.is_(True)))
    )
    if dataset_ids:
        stmt = stmt.where(Dataset.id.in_(dataset_ids))
    count = 0
    for dataset in (await session.scalars(stmt)).all():
        count += len(await run_checks_for_dataset(session, dataset))
    return count
