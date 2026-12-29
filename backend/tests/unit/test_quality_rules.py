from datetime import UTC, date, datetime, timedelta

import pytest

from app.models import Dataset, DatasetMetric, DatasetVersion, QualityCheck
from app.models.enums import CheckStatus, CheckType, QualityStatus, Severity, UpdateFrequency
from app.services.quality import evaluate, rollup

NOW = datetime(2026, 6, 1, 12, tzinfo=UTC)


def metric(
    rows: int, lag: float = 1.0, nulls: dict[str, float] | None = None, days_ago: int = 0
) -> DatasetMetric:
    return DatasetMetric(
        observed_on=date(2026, 6, 1) - timedelta(days=days_ago),
        row_count=rows,
        freshness_lag_hours=lag,
        null_rates=nulls or {},
    )


def check(
    kind: CheckType,
    threshold: float | None = None,
    severity: Severity = Severity.WARNING,
    column: str | None = None,
) -> QualityCheck:
    return QualityCheck(
        name="c", check_type=kind, threshold=threshold, severity=severity, column_name=column
    )


def dataset(hours_ago: float | None = 1) -> Dataset:
    return Dataset(
        update_frequency=UpdateFrequency.DAILY,
        last_refreshed_at=None if hours_ago is None else NOW - timedelta(hours=hours_ago),
    )


def test_freshness_pass_and_violation_severity() -> None:
    assert (
        evaluate(check(CheckType.FRESHNESS, 24), dataset(5), [], [], NOW).status == CheckStatus.PASS
    )
    warn = evaluate(check(CheckType.FRESHNESS, 24), dataset(30), [], [], NOW)
    assert warn.status == CheckStatus.WARN
    assert warn.observed == pytest.approx(30.0)
    fail = evaluate(check(CheckType.FRESHNESS, 24, Severity.CRITICAL), dataset(30), [], [], NOW)
    assert fail.status == CheckStatus.FAIL


def test_freshness_errors_when_never_refreshed() -> None:
    assert (
        evaluate(check(CheckType.FRESHNESS, 24), dataset(None), [], [], NOW).status
        == CheckStatus.ERROR
    )


def test_row_count_minimum() -> None:
    c = check(CheckType.ROW_COUNT_MIN, 1000, Severity.CRITICAL)
    assert evaluate(c, dataset(), [metric(5000)], [], NOW).status == CheckStatus.PASS
    out = evaluate(c, dataset(), [metric(10)], [], NOW)
    assert out.status == CheckStatus.FAIL
    assert "10 rows" in out.message
    assert evaluate(c, dataset(), [], [], NOW).status == CheckStatus.ERROR


def test_row_count_change_detects_volume_drop() -> None:
    c = check(CheckType.ROW_COUNT_CHANGE, 25)
    steady = [metric(1050), metric(1000, days_ago=1)]
    drop = [metric(500), metric(1000, days_ago=1)]
    assert evaluate(c, dataset(), steady, [], NOW).status == CheckStatus.PASS
    out = evaluate(c, dataset(), drop, [], NOW)
    assert out.status == CheckStatus.WARN
    assert out.observed == pytest.approx(50.0)
    assert evaluate(c, dataset(), [metric(1)], [], NOW).status == CheckStatus.ERROR


def test_row_count_change_from_zero() -> None:
    out = evaluate(
        check(CheckType.ROW_COUNT_CHANGE, 25),
        dataset(),
        [metric(10), metric(0, days_ago=1)],
        [],
        NOW,
    )
    assert out.observed == 100.0


def test_null_rate() -> None:
    c = check(CheckType.NULL_RATE, 0.05, column="email")
    assert (
        evaluate(c, dataset(), [metric(10, nulls={"email": 0.01})], [], NOW).status
        == CheckStatus.PASS
    )
    assert (
        evaluate(c, dataset(), [metric(10, nulls={"email": 0.2})], [], NOW).status
        == CheckStatus.WARN
    )
    assert evaluate(c, dataset(), [metric(10)], [], NOW).status == CheckStatus.ERROR
    assert (
        evaluate(check(CheckType.NULL_RATE, 0.05), dataset(), [metric(1)], [], NOW).status
        == CheckStatus.ERROR
    )


def test_schema_drift_only_counts_structural_changes() -> None:
    c = check(CheckType.SCHEMA_DRIFT)
    cosmetic = DatasetVersion(changes=[{"field": "columns.id.description", "old": "", "new": "x"}])
    structural = DatasetVersion(
        changes=[
            {"field": "columns.total", "old": None, "new": {"name": "total"}},
            {"field": "columns.id.data_type", "old": "int", "new": "bigint"},
        ]
    )
    assert evaluate(c, dataset(), [], [cosmetic], NOW).status == CheckStatus.PASS
    out = evaluate(c, dataset(), [], [cosmetic, structural], NOW)
    assert out.status == CheckStatus.WARN
    assert out.observed == 2


@pytest.mark.parametrize(
    ("statuses", "expected"),
    [
        ([], QualityStatus.UNKNOWN),
        ([CheckStatus.ERROR], QualityStatus.UNKNOWN),
        ([CheckStatus.PASS, CheckStatus.ERROR], QualityStatus.HEALTHY),
        ([CheckStatus.PASS, CheckStatus.WARN], QualityStatus.WARNING),
        ([CheckStatus.WARN, CheckStatus.FAIL, CheckStatus.PASS], QualityStatus.FAILING),
    ],
)
def test_rollup(statuses: list[CheckStatus], expected: QualityStatus) -> None:
    assert rollup(statuses) == expected
