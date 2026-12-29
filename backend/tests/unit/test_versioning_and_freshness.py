from datetime import UTC, datetime, timedelta

import pytest

from app.models.enums import FreshnessStatus, UpdateFrequency
from app.services.datasets import diff_snapshots, summarise
from app.services.freshness import freshness_status


def snap(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "title": "Orders",
        "description": "d",
        "domain": "sales",
        "tags": ["a"],
        "dataset_type": "table",
        "update_frequency": "daily",
        "owner_team": "commerce",
        "certified": False,
        "columns": [
            {
                "name": "id",
                "data_type": "bigint",
                "description": "",
                "is_pii": False,
                "pii_category": None,
                "nullable": False,
                "is_primary_key": True,
            },
            {
                "name": "email",
                "data_type": "text",
                "description": "",
                "is_pii": True,
                "pii_category": "contact",
                "nullable": True,
                "is_primary_key": False,
            },
        ],
    }
    base.update(overrides)
    return base


def test_no_changes_produces_empty_diff() -> None:
    assert diff_snapshots(snap(), snap()) == []
    assert summarise([]) == "No changes"


def test_top_level_field_changes_are_reported() -> None:
    changes = diff_snapshots(snap(), snap(title="Orders v2", tags=["a", "b"]))
    assert {"field": "title", "old": "Orders", "new": "Orders v2"} in changes
    assert {"field": "tags", "old": ["a"], "new": ["a", "b"]} in changes
    assert summarise(changes) == "Updated tags, title"


def test_column_add_remove_and_modify() -> None:
    old = snap()
    new_cols = [dict(c) for c in old["columns"]]  # type: ignore[attr-defined]
    new_cols[1]["is_pii"] = False  # email no longer PII
    new_cols = [
        new_cols[1],
        {
            "name": "total",
            "data_type": "numeric",
            "description": "",
            "is_pii": False,
            "pii_category": None,
            "nullable": True,
            "is_primary_key": False,
        },
    ]
    changes = diff_snapshots(old, snap(columns=new_cols))
    fields = [c["field"] for c in changes]
    assert "columns.total" in fields  # added
    assert "columns.id" in fields  # removed
    assert "columns.email.is_pii" in fields  # modified
    added = next(c for c in changes if c["field"] == "columns.total")
    assert added["old"] is None and added["new"]["data_type"] == "numeric"
    # Columns sort after top-level fields; summary counts column changes.
    assert summarise(changes) == "Updated 3 column changes"


def test_summary_mentions_fields_and_column_count() -> None:
    changes = [
        {"field": "title", "old": 1, "new": 2},
        {"field": "columns.x", "old": None, "new": {}},
    ]
    assert summarise(changes) == "Updated title, 1 column change"


NOW = datetime(2026, 6, 1, 12, tzinfo=UTC)


@pytest.mark.parametrize(
    ("freq", "age", "expected"),
    [
        (UpdateFrequency.HOURLY, timedelta(hours=2), FreshnessStatus.FRESH),
        (UpdateFrequency.HOURLY, timedelta(hours=4), FreshnessStatus.STALE),
        (UpdateFrequency.DAILY, timedelta(hours=30), FreshnessStatus.FRESH),
        (UpdateFrequency.DAILY, timedelta(hours=40), FreshnessStatus.STALE),
        (UpdateFrequency.WEEKLY, timedelta(days=7), FreshnessStatus.FRESH),
        (UpdateFrequency.AD_HOC, timedelta(days=400), FreshnessStatus.FRESH),
    ],
)
def test_freshness_sla(freq: UpdateFrequency, age: timedelta, expected: FreshnessStatus) -> None:
    assert freshness_status(freq, NOW - age, now=NOW) == expected


def test_never_refreshed_is_unknown() -> None:
    assert freshness_status(UpdateFrequency.DAILY, None, now=NOW) == FreshnessStatus.UNKNOWN
