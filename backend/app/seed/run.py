"""Seed the catalogue with realistic fictional data.

python -m app.seed            # refuses to run if data exists
python -m app.seed --reset    # wipe and re-seed
"""

import argparse
import asyncio
import math
import random
import uuid
from datetime import UTC, datetime, time, timedelta
from typing import Any

from sqlalchemy import func, insert, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import Base, dispose_engine, get_sessionmaker
from app.core.security import hash_password
from app.models import (
    AccessRequest,
    AuditLog,
    ColumnLineage,
    Dashboard,
    DashboardTile,
    Dataset,
    DatasetMetric,
    DatasetVersion,
    IngestionJob,
    LineageEdge,
    Notification,
    QualityCheck,
    QualityCheckRun,
    SavedSearch,
    SearchOutbox,
    Team,
    User,
)
from app.models.enums import (
    AccessLevel,
    AccessRequestStatus,
    CheckType,
    DatasetType,
    JobKind,
    JobStatus,
    Role,
    Severity,
    TileType,
    UpdateFrequency,
)
from app.schemas.datasets import ColumnIn, DatasetCreate
from app.seed.specs import DEMO_PASSWORD, DOMAIN_TEAM, RICH_DESCRIPTIONS, SPECS, TEAMS, USERS, Spec
from app.services import datasets as dataset_service
from app.services import quality as quality_service
from app.services import search as search_service

RNG = random.Random(20261229)
NOW = datetime.now(UTC).replace(microsecond=0)
TODAY = NOW.date()
HISTORY_DAYS = 90

FREQ_LAG_HOURS: dict[str, tuple[float, float]] = {
    "realtime": (0.02, 0.3),
    "hourly": (0.3, 1.8),
    "daily": (3.0, 14.0),
    "weekly": (20.0, 150.0),
    "monthly": (100.0, 600.0),
    "ad_hoc": (24.0, 900.0),
}


COLUMN_HINTS: list[tuple[str, str]] = [
    ("email", "Email address. Personal data: restricted."),
    ("phone", "Phone number in E.164 format. Personal data: restricted."),
    ("first_name", "Given name. Personal data: restricted."),
    ("last_name", "Family name. Personal data: restricted."),
    ("date_of_birth", "Date of birth. Personal data: restricted."),
    ("address", "Postal address line. Personal data: restricted."),
    ("currency", "ISO 4217 currency code."),
    ("country", "ISO 3166-1 alpha-2 country code."),
    ("status", "Lifecycle status; see the dataset description for allowed values."),
    ("created_at", "When the record was created (UTC)."),
    ("updated_at", "When the record was last modified (UTC)."),
]


def describe_column(name: str) -> str:
    """Plausible column descriptions for seed data that lacks an explicit one."""
    for key, hint in COLUMN_HINTS:
        if name == key or name.endswith(f"_{key}"):
            return hint
    words = name.replace("_", " ")
    if name.endswith("_id"):
        return f"Identifier of the {words[:-3]}."
    if name.endswith("_at"):
        return f"{words[:-3].capitalize()} timestamp (UTC)."
    if name.endswith(("_date", "_day")):
        return f"{words.capitalize()} (calendar date)."
    if name.startswith(("is_", "has_")):
        return f"Flag: {words.split(' ', 1)[1]}."
    if name.endswith(("_amount", "_value", "_revenue", "_cost")):
        return f"{words.capitalize()}, in the reporting currency."
    if name.endswith(("_count", "_qty", "_quantity")):
        return f"{words.capitalize()}."
    if name.endswith(("_pct", "_rate")):
        return f"{words.capitalize()} as a fraction between 0 and 1."
    return ""


def parse_column(raw: str) -> ColumnIn:
    parts = raw.split(":", 3)
    name, dtype = parts[0], parts[1]
    flags = parts[2].split(",") if len(parts) > 2 and parts[2] else []
    desc = parts[3] if len(parts) > 3 else describe_column(name)
    pii = next((f.split("=", 1)[1] for f in flags if f.startswith("pii=")), None)
    return ColumnIn(
        name=name,
        data_type=dtype,
        description=desc,
        is_pii=pii is not None,
        pii_category=pii,
        nullable="nn" not in flags and "pk" not in flags,
        is_primary_key="pk" in flags,
    )


def describe(spec: Spec, upstream_titles: list[str]) -> str:
    if spec.key in RICH_DESCRIPTIONS:
        return RICH_DESCRIPTIONS[spec.key]
    layer_text = {
        "raw": "Landed as-is from the source system by the ingestion pipelines; schema follows the source.",
        "staging": "Light-touch model: renames columns to warehouse conventions, casts types and removes duplicate rows.",
        "core": "Conformed model maintained by the owning team. Safe to join across domains.",
        "mart": "Purpose-built aggregate for reporting and dashboards.",
        "ml": "Output of a scheduled machine-learning model. Scores are refreshed on the cadence below.",
        "export": "Outbound data product delivered to an external consumer. Schema changes need a contract update.",
        "reference": "Manually maintained reference data.",
    }[spec.layer]
    lines = [spec.summary, "", layer_text]
    if upstream_titles:
        lines += ["", "**Built from:** " + ", ".join(f"`{t}`" for t in upstream_titles)]
    if "deprecated" in spec.tags:
        lines += ["", "> ⚠️ Scheduled for removal. Migrate consumers before the end of the quarter."]
    return "\n".join(lines)


def humanise(spec: Spec) -> str:
    if spec.title:
        return spec.title
    from app.services.ingestion import humanise as h

    return h(spec.name)


async def reset(session: AsyncSession) -> None:
    tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
    await session.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
    await session.commit()


async def seed_people(session: AsyncSession) -> tuple[dict[str, Team], dict[str, User]]:
    teams = {
        slug: Team(slug=slug, name=name, description=desc, slack_channel=chan)
        for slug, name, desc, chan in TEAMS
    }
    session.add_all(teams.values())
    await session.flush()
    hashed = hash_password(DEMO_PASSWORD)  # same demo password for every fictional account
    users: dict[str, User] = {}
    for email, name, role, team in USERS:
        users[email] = User(
            email=email,
            full_name=name,
            hashed_password=hashed,
            role=Role(role),
            team_id=teams[team].id if team else None,
            last_login_at=NOW - timedelta(hours=RNG.randint(1, 300)),
        )
    session.add_all(users.values())
    await session.flush()
    return teams, users


def steward_for(team_slug: str, users: dict[str, User], teams: dict[str, Team]) -> User:
    team_id = teams[team_slug].id
    for u in users.values():
        if u.team_id == team_id and u.role == Role.STEWARD:
            return u
    return users["admin@example.com"]


async def seed_datasets(
    session: AsyncSession, teams: dict[str, Team], users: dict[str, User]
) -> dict[str, Dataset]:
    specs = {s.key: s for s in SPECS}
    raw_columns: dict[str, list[ColumnIn]] = {}
    out: dict[str, Dataset] = {}
    for spec in SPECS:
        team_slug = DOMAIN_TEAM[spec.domain]
        if spec.layer == "staging":
            columns = [c.model_copy() for c in raw_columns[spec.upstream[0]]]
        else:
            columns = [parse_column(c) for c in spec.columns]
        raw_columns[spec.key] = columns
        upstream_titles = [specs[u].name for u in spec.upstream]
        payload = DatasetCreate(
            name=spec.name,
            title=humanise(spec),
            description=describe(spec, upstream_titles),
            domain=spec.domain,
            tags=spec.tags,
            dataset_type=DatasetType(spec.dataset_type),
            source_system=spec.source_system,
            update_frequency=UpdateFrequency(spec.frequency),
            owner_team_id=teams[team_slug].id,
            columns=columns,
        )
        actor = steward_for(team_slug, users, teams)
        ds = await dataset_service.create_dataset(session, actor, payload, urn=spec.urn)
        out[spec.key] = ds
    await session.flush()
    for spec in SPECS:
        if spec.certified:
            ds = out[spec.key]
            await dataset_service.set_certification(
                session,
                steward_for(DOMAIN_TEAM[spec.domain], users, teams),
                ds,
                True,
                "Meets certification checklist: owner, docs, tests and SLA in place.",
            )
    await session.flush()
    return out


def column_mappings(up: Dataset, down: Dataset) -> list[tuple[str, str, str]]:
    up_cols = {c.name for c in up.columns}
    maps: list[tuple[str, str, str]] = []
    for col in down.columns:
        if col.name in up_cols:
            maps.append(
                (
                    col.name,
                    col.name,
                    "rename/cast" if up.name.startswith(("stg_",)) is False else "",
                )
            )
        elif col.name.endswith("_usd") and col.name[:-4] in up_cols:
            maps.append((col.name[:-4], col.name, "fx convert"))
        elif col.name == "full_name" and {"first_name", "last_name"} <= up_cols:
            maps += [("first_name", "full_name", "concat"), ("last_name", "full_name", "concat")]
        elif col.name == "net_amount" and "total_amount" in up_cols:
            maps.append(("total_amount", "net_amount", "minus refunds"))
        elif col.name == "gross_amount" and "total_amount" in up_cols:
            maps.append(("total_amount", "gross_amount", ""))
        elif col.name == "order_date" and "ordered_at" in up_cols:
            maps.append(("ordered_at", "order_date", "date_trunc"))
    return maps


async def seed_lineage(
    session: AsyncSession, datasets: dict[str, Dataset], users: dict[str, User]
) -> int:
    count = 0
    for spec in SPECS:
        down = datasets[spec.key]
        for key in spec.upstream:
            up = datasets[key]
            transformation = {
                "staging": "dbt: staging model",
                "core": "dbt: core model",
                "mart": "dbt: mart",
                "ml": "ml pipeline: batch scoring",
                "export": "export job: nightly",
            }.get(spec.layer, "pipeline")
            edge = LineageEdge(
                upstream_id=up.id,
                downstream_id=down.id,
                transformation=transformation,
                created_by_id=users["admin@example.com"].id,
                column_mappings=[
                    ColumnLineage(upstream_column=u, downstream_column=d, transform=t)
                    for u, d, t in column_mappings(up, down)
                ],
            )
            session.add(edge)
            count += 1
    await session.flush()
    return count


EDITS: list[dict[str, Any]] = [
    {"tags_add": ["finance-approved"]},
    {
        "description_append": "\n\n### Changelog\n- Added late-arriving data handling (T+2 backfill)."
    },
    {"column_desc": True},
    {"pii_fix": True},
    {"add_column": ("ingested_at", "timestamptz", "Load timestamp added by the pipeline")},
    {"frequency": True},
]


async def seed_history(
    session: AsyncSession, datasets: dict[str, Dataset], users: dict[str, User]
) -> None:
    editors = [u for u in users.values() if u.role in (Role.STEWARD, Role.ADMIN)]
    keys = [k for k in datasets if not k.split(".")[1].startswith("stg_")]
    # Flagship datasets always get a rich, deterministic history for the demo.
    featured = [k for k in ("sales.fct_orders", "sales.dim_customers") if k in datasets]
    plan: list[tuple[str, list[dict[str, Any]]]] = [
        (k, [EDITS[4], EDITS[0], EDITS[3]]) for k in featured
    ]
    plan += [
        (k, RNG.sample(EDITS, RNG.randint(1, 3)))
        for k in RNG.sample([k for k in keys if k not in featured], 45)
    ]
    for key, edits in plan:
        ds = datasets[key]
        for edit in edits:
            actor = RNG.choice(editors)
            fields: dict[str, Any] = {}
            columns = None
            if "tags_add" in edit:
                fields["tags"] = sorted({*ds.tags, *edit["tags_add"]})
            elif "description_append" in edit:
                fields["description"] = ds.description + edit["description_append"]
            elif "frequency" in edit and ds.update_frequency == UpdateFrequency.DAILY:
                fields["update_frequency"] = UpdateFrequency.HOURLY
            elif "column_desc" in edit or "pii_fix" in edit or "add_column" in edit:
                columns = [ColumnIn.model_validate(c, from_attributes=True) for c in ds.columns]
                if "add_column" in edit:
                    n, t, d = edit["add_column"]
                    if all(c.name != n for c in columns):
                        columns.append(ColumnIn(name=n, data_type=t, description=d))
                elif "pii_fix" in edit:
                    for c in columns:
                        if c.name in ("customer_id", "user_id") and not c.is_pii:
                            c.is_pii, c.pii_category = True, "pseudonymous_id"
                            break
                else:
                    for c in columns:
                        if not c.description:
                            c.description = f"{c.name.replace('_', ' ').capitalize()} as reported by the source."
                            break
            if fields or columns is not None:
                await dataset_service.update_dataset(session, actor, ds, fields, columns=columns)
    await session.flush()

    # Spread history over time: creation 120-400 days ago, edits afterwards.
    for ds in datasets.values():
        created = NOW - timedelta(days=RNG.randint(120, 400), hours=RNG.randint(0, 23))
        ds.created_at = created
        versions = (
            await session.scalars(
                select(DatasetVersion)
                .where(DatasetVersion.dataset_id == ds.id)
                .order_by(DatasetVersion.version)
            )
        ).all()
        span = (NOW - created).total_seconds()
        stamps = sorted(created + timedelta(seconds=RNG.uniform(0, span)) for _ in versions[1:])
        versions[0].changed_at = created
        for v, ts in zip(versions[1:], stamps, strict=True):
            v.changed_at = ts
        last = stamps[-1] if stamps else created
        ds.updated_at = last
        await session.execute(
            update(AuditLog)
            .where(AuditLog.entity_id == str(ds.id), AuditLog.action == "dataset.create")
            .values(created_at=created)
        )
    await session.flush()


def _series(base: int, days: int, *, growth: float, weekly: bool, noise: float) -> list[int]:
    values = []
    for i in range(days):
        day_index = i - days + 1
        trend = base * math.exp(growth * day_index)
        season = 1 + (0.12 * math.sin(2 * math.pi * (i % 7) / 7) if weekly else 0)
        values.append(max(0, int(trend * season * (1 + RNG.uniform(-noise, noise)))))
    return values


async def seed_metrics(
    session: AsyncSession, datasets: dict[str, Dataset]
) -> dict[str, dict[str, Any]]:
    """Daily metrics for the last 90 days, with a handful of deliberate incidents."""
    specs = {s.key: s for s in SPECS}
    keys = list(datasets)
    volume_drop = set(RNG.sample(keys, 7))
    stale = set(RNG.sample([k for k in keys if specs[k].frequency in ("hourly", "daily")], 9))
    null_spike = set(RNG.sample(keys, 6))
    meta: dict[str, dict[str, Any]] = {}
    rows: list[dict[str, Any]] = []
    for key, ds in datasets.items():
        spec = specs[key]
        growth = RNG.uniform(0.0005, 0.006) if spec.layer not in ("reference",) else 0.0
        weekly = spec.dataset_type in ("stream",) or spec.layer == "mart"
        values = _series(spec.rows, HISTORY_DAYS, growth=growth, weekly=weekly, noise=0.01)
        if key in volume_drop:
            values[-1] = int(values[-2] * RNG.uniform(0.45, 0.65))
        lo, hi = FREQ_LAG_HOURS[spec.frequency]
        nullable = [c.name for c in ds.columns if c.nullable][:2]
        for i, rc in enumerate(values):
            day = TODAY - timedelta(days=HISTORY_DAYS - 1 - i)
            lag = RNG.uniform(lo, hi)
            if RNG.random() < 0.04:
                lag *= RNG.uniform(2.5, 4)  # occasional late load
            if key in stale and i >= HISTORY_DAYS - 3:
                lag = 30 + 24 * (i - (HISTORY_DAYS - 3)) + RNG.uniform(0, 6)
            nulls = {c: round(RNG.uniform(0.001, 0.03), 4) for c in nullable}
            if key in null_spike and i == HISTORY_DAYS - 1 and nullable:
                nulls[nullable[0]] = round(RNG.uniform(0.18, 0.35), 4)
            rows.append(
                {
                    "dataset_id": ds.id,
                    "observed_on": day,
                    "row_count": rc,
                    "freshness_lag_hours": round(lag, 2),
                    "null_rates": nulls,
                }
            )
        last_lag = rows[-1]["freshness_lag_hours"]
        ds.row_count = values[-1]
        ds.last_refreshed_at = NOW - timedelta(hours=last_lag)
        meta[key] = {"nullable": nullable, "drop": key in volume_drop, "stale": key in stale}
    for start in range(0, len(rows), 2000):
        await session.execute(insert(DatasetMetric), rows[start : start + 2000])
    await session.flush()
    return meta


async def seed_quality(
    session: AsyncSession,
    datasets: dict[str, Dataset],
    meta: dict[str, dict[str, Any]],
    users: dict[str, User],
) -> int:
    specs = {s.key: s for s in SPECS}
    checks_created = 0
    candidates = [k for k in datasets if specs[k].layer in ("core", "mart", "raw", "ml", "export")]
    for key in candidates:
        if RNG.random() > 0.8 and not specs[key].certified:
            continue
        ds = datasets[key]
        spec = specs[key]
        freshness_limit = {
            "realtime": 1,
            "hourly": 3,
            "daily": 26,
            "weekly": 192,
            "monthly": 800,
            "ad_hoc": 2000,
        }[spec.frequency]
        defs: list[QualityCheck] = [
            QualityCheck(
                dataset_id=ds.id,
                name="Freshness within SLA",
                check_type=CheckType.FRESHNESS,
                threshold=freshness_limit,
                severity=Severity.CRITICAL if spec.certified else Severity.WARNING,
            ),
            QualityCheck(
                dataset_id=ds.id,
                name="Daily volume change < 25%",
                check_type=CheckType.ROW_COUNT_CHANGE,
                threshold=25,
                severity=Severity.CRITICAL if meta[key]["drop"] else Severity.WARNING,
            ),
        ]
        if meta[key]["nullable"]:
            col = meta[key]["nullable"][0]
            defs.append(
                QualityCheck(
                    dataset_id=ds.id,
                    name=f"{col} null rate < 5%",
                    check_type=CheckType.NULL_RATE,
                    column_name=col,
                    threshold=0.05,
                    severity=Severity.WARNING,
                )
            )
        if spec.certified:
            defs.append(
                QualityCheck(
                    dataset_id=ds.id,
                    name="No unreviewed schema drift",
                    check_type=CheckType.SCHEMA_DRIFT,
                    severity=Severity.WARNING,
                )
            )
            defs.append(
                QualityCheck(
                    dataset_id=ds.id,
                    name="Row count above floor",
                    check_type=CheckType.ROW_COUNT_MIN,
                    threshold=max(1, int((ds.row_count or 1) * 0.5)),
                    severity=Severity.CRITICAL,
                )
            )
        for c in defs:
            c.created_by_id = users["admin@example.com"].id
        session.add_all(defs)
        checks_created += len(defs)
    await session.flush()

    # Backfill 30 days of run history from the metrics, then a "current" run via the real evaluator.
    metrics_by_ds: dict[uuid.UUID, list[DatasetMetric]] = {}
    for m in (
        await session.scalars(select(DatasetMetric).order_by(DatasetMetric.observed_on.desc()))
    ).all():
        metrics_by_ds.setdefault(m.dataset_id, []).append(m)
    checks = (await session.scalars(select(QualityCheck))).all()
    run_rows: list[dict[str, Any]] = []
    ds_by_id = {d.id: d for d in datasets.values()}
    for check in checks:
        ms = metrics_by_ds.get(check.dataset_id, [])
        for back in range(30, 0, -1):
            window = ms[back : back + 2]
            if not window:
                continue
            ran_at = datetime.combine(TODAY - timedelta(days=back), time(6, 0), tzinfo=UTC)
            fake = Dataset(
                last_refreshed_at=ran_at - timedelta(hours=window[0].freshness_lag_hours),
                update_frequency=ds_by_id[check.dataset_id].update_frequency,
            )
            outcome = quality_service.evaluate(check, fake, window, [], ran_at)
            run_rows.append(
                {
                    "check_id": check.id,
                    "dataset_id": check.dataset_id,
                    "status": outcome.status.value,
                    "observed_value": outcome.observed,
                    "message": outcome.message,
                    "ran_at": ran_at,
                }
            )
    for start in range(0, len(run_rows), 2000):
        await session.execute(insert(QualityCheckRun), run_rows[start : start + 2000])
    await quality_service.run_all_checks(session)
    await session.flush()
    return checks_created


async def seed_access_requests(
    session: AsyncSession, datasets: dict[str, Dataset], users: dict[str, User]
) -> None:
    pii_sets = [d for d in datasets.values() if d.has_pii and not d.name.startswith("stg_")]
    requesters = [u for u in users.values() if u.role == Role.VIEWER]
    justifications = [
        "Building the quarterly retention analysis for the leadership review.",
        "Need to validate attribution numbers against the finance close.",
        "Investigating a spike in support tickets for the EU region.",
        "Training a churn model; will only use pseudonymised columns.",
        "Ad-hoc request from the CFO office for the board pack.",
        "Debugging a pipeline failure in a downstream mart.",
    ]
    plan = (
        [AccessRequestStatus.APPROVED] * 10
        + [AccessRequestStatus.DENIED] * 4
        + [AccessRequestStatus.PENDING] * 8
    )
    used: set[tuple[uuid.UUID, uuid.UUID]] = set()
    for status in plan:
        for _ in range(10):
            ds = RNG.choice(pii_sets)
            req_user = RNG.choice(requesters)
            if (ds.id, req_user.id) not in used:
                break
        used.add((ds.id, req_user.id))
        created = NOW - timedelta(days=RNG.randint(0, 40), hours=RNG.randint(0, 23))
        decider = next(
            (u for u in users.values() if u.team_id == ds.owner_team_id and u.role == Role.STEWARD),
            users["admin@example.com"],
        )
        req = AccessRequest(
            dataset_id=ds.id,
            requester_id=req_user.id,
            access_level=AccessLevel.READ if RNG.random() < 0.85 else AccessLevel.WRITE,
            justification=RNG.choice(justifications),
            status=status,
            created_at=created,
            updated_at=created,
        )
        if status != AccessRequestStatus.PENDING:
            req.decided_by_id = decider.id
            req.decided_at = created + timedelta(hours=RNG.randint(1, 30))
            req.decision_note = (
                "Approved for 90 days."
                if status == AccessRequestStatus.APPROVED
                else "Please use the pseudonymised mart instead."
            )
            if status == AccessRequestStatus.APPROVED:
                req.expires_at = req.decided_at + timedelta(days=90)
        session.add(req)
        await session.flush()
        session.add(
            AuditLog(
                actor_id=req_user.id,
                action="access.request",
                entity_type="access_request",
                entity_id=str(req.id),
                details={"dataset": ds.urn, "level": req.access_level.value},
                created_at=created,
            )
        )
        if req.decided_at:
            session.add(
                AuditLog(
                    actor_id=decider.id,
                    action="access.approve"
                    if status == AccessRequestStatus.APPROVED
                    else "access.deny",
                    entity_type="access_request",
                    entity_id=str(req.id),
                    details={
                        "dataset": ds.urn,
                        "requester": req_user.email,
                        "note": req.decision_note,
                    },
                    created_at=req.decided_at,
                )
            )
    # Make sure the demo viewer has one pending request with the demo steward's team.
    target = datasets["sales.dim_customers"]
    viewer = users["viewer@example.com"]
    if (target.id, viewer.id) not in used:
        session.add(
            AccessRequest(
                dataset_id=target.id,
                requester_id=viewer.id,
                access_level=AccessLevel.READ,
                justification="Joining customer segments to app usage for the retention deep-dive.",
                created_at=NOW - timedelta(hours=5),
                updated_at=NOW - timedelta(hours=5),
            )
        )
    await session.flush()


async def seed_dashboards(
    session: AsyncSession, datasets: dict[str, Dataset], users: dict[str, User]
) -> None:
    def tile(title: str, config: dict[str, Any]) -> DashboardTile:
        return DashboardTile(
            id=uuid.uuid4(), tile_type=TileType(config["kind"]), title=title, config=config
        )

    def ids(*keys: str) -> list[str]:
        return [str(datasets[k].id) for k in keys]

    boards = [
        (
            users["steward@example.com"],
            "Commerce data health",
            True,
            "Volumes and freshness for the core commerce models.",
            [
                (tile("Catalogue size", {"kind": "stat", "stat": "datasets"}), 3, 2),
                (tile("Certified datasets", {"kind": "stat", "stat": "certified"}), 3, 2),
                (tile("Stale datasets", {"kind": "stat", "stat": "stale"}), 3, 2),
                (tile("Failing quality", {"kind": "stat", "stat": "failing_quality"}), 3, 2),
                (
                    tile(
                        "Orders fact - row count",
                        {
                            "kind": "chart",
                            "dataset_ids": ids("sales.fct_orders", "sales.fct_order_items"),
                            "metric": "row_count",
                            "days": 60,
                            "chart": "line",
                        },
                    ),
                    8,
                    5,
                ),
                (
                    tile(
                        "Runbook",
                        {
                            "kind": "markdown",
                            "body": "### On-call runbook\n1. Check **freshness** tiles first.\n2. If `fct_orders` is late, look at the payments stream.\n3. Escalate in `#commerce-data`.",
                        },
                    ),
                    4,
                    5,
                ),
                (
                    tile(
                        "Freshness lag (hours)",
                        {
                            "kind": "chart",
                            "dataset_ids": ids(
                                "sales.agg_daily_sales", "sales.dim_customers", "sales.fct_refunds"
                            ),
                            "metric": "freshness_lag_hours",
                            "days": 30,
                            "chart": "bar",
                        },
                    ),
                    8,
                    5,
                ),
                (
                    tile(
                        "Data contract docs",
                        {
                            "kind": "link",
                            "url": "https://example.com/data-contracts/commerce",
                            "description": "Contract definitions and change policy for commerce data products.",
                        },
                    ),
                    4,
                    3,
                ),
            ],
        ),
        (
            users["viewer@example.com"],
            "Product usage overview",
            False,
            "My personal view of product usage datasets.",
            [
                (
                    tile(
                        "Sessions volume",
                        {
                            "kind": "chart",
                            "dataset_ids": ids("product.fct_user_sessions"),
                            "metric": "row_count",
                            "days": 90,
                            "chart": "area",
                        },
                    ),
                    8,
                    5,
                ),
                (
                    tile(
                        "Notes",
                        {
                            "kind": "markdown",
                            "body": "Retention review on **Thursday**. Compare DAU with funnel conversion.",
                        },
                    ),
                    4,
                    5,
                ),
                (
                    tile(
                        "DAU table freshness",
                        {
                            "kind": "chart",
                            "dataset_ids": ids(
                                "product.daily_active_users", "product.funnel_conversion"
                            ),
                            "metric": "freshness_lag_hours",
                            "days": 30,
                            "chart": "line",
                        },
                    ),
                    12,
                    5,
                ),
            ],
        ),
        (
            users["admin@example.com"],
            "Platform operations",
            True,
            "Platform-wide catalogue and pipeline health.",
            [
                (tile("Datasets", {"kind": "stat", "stat": "datasets"}), 3, 2),
                (tile("Datasets with PII", {"kind": "stat", "stat": "with_pii"}), 3, 2),
                (tile("Lineage edges", {"kind": "stat", "stat": "lineage_edges"}), 3, 2),
                (
                    tile(
                        "Pipeline runs rows",
                        {
                            "kind": "stat",
                            "stat": "row_count",
                            "dataset_id": str(datasets["platform.fct_pipeline_runs"].id),
                        },
                    ),
                    3,
                    2,
                ),
                (
                    tile(
                        "Warehouse cost model",
                        {
                            "kind": "chart",
                            "dataset_ids": ids(
                                "platform.fct_warehouse_costs", "platform.query_history"
                            ),
                            "metric": "row_count",
                            "days": 90,
                            "chart": "line",
                        },
                    ),
                    12,
                    5,
                ),
            ],
        ),
    ]
    for owner, name, shared, desc, tiles in boards:
        dash = Dashboard(
            owner_id=owner.id,
            name=name,
            description=desc,
            is_shared=shared,
            tiles=[t for t, _, _ in tiles],
        )
        layout: list[dict[str, int | str]] = []
        x = y = row_h = 0
        for t, w, h in tiles:
            if x + w > 12:
                x, y, row_h = 0, y + row_h, 0
            layout.append({"i": str(t.id), "x": x, "y": y, "w": w, "h": h})
            x += w
            row_h = max(row_h, h)
        dash.layout = {"lg": layout}
        session.add(dash)
    await session.flush()


async def seed_personal(session: AsyncSession, users: dict[str, User]) -> None:
    viewer = users["viewer@example.com"]
    steward = users["steward@example.com"]
    session.add_all(
        [
            SavedSearch(
                user_id=viewer.id,
                name="Customer data with PII",
                query="customer",
                filters={"pii": ["true"]},
                alert_enabled=True,
                last_checked_at=NOW - timedelta(days=2),
            ),
            SavedSearch(
                user_id=viewer.id,
                name="Certified product datasets",
                query="",
                filters={"domain": ["product"], "certified": ["true"]},
                alert_enabled=False,
            ),
            SavedSearch(
                user_id=steward.id,
                name="Anything touching orders",
                query="orders",
                filters={},
                alert_enabled=True,
                last_checked_at=NOW - timedelta(days=1),
            ),
        ]
    )
    session.add_all(
        [
            Notification(
                user_id=viewer.id,
                kind="saved_search",
                title="3 new or updated matches for “Customer data with PII”",
                body="Customer 360, Customers (dimension), Churn Risk Predictions",
                link="/search?q=customer&pii=true",
                created_at=NOW - timedelta(hours=20),
            ),
            Notification(
                user_id=viewer.id,
                kind="access_decision",
                title="Welcome to the data catalogue",
                body="Search for datasets, explore lineage and request access from here.",
                link="/search",
                created_at=NOW - timedelta(days=3),
                read_at=NOW - timedelta(days=2),
            ),
        ]
    )
    jobs = [
        IngestionJob(
            kind=JobKind.MANIFEST,
            source_name="partner-feeds.json",
            status=JobStatus.SUCCEEDED,
            params={"format": "json", "filename": "partner-feeds.json"},
            progress=12,
            total=12,
            stats={"created": 0, "updated": 3, "unchanged": 9, "failed": 0, "edges": 0},
            log=[
                {
                    "ts": (NOW - timedelta(days=6)).isoformat(),
                    "level": "info",
                    "message": "Done: 0 created, 3 updated, 9 unchanged, 0 failed, 0 lineage edges",
                }
            ],
            created_by_id=users["admin@example.com"].id,
            created_at=NOW - timedelta(days=6),
            started_at=NOW - timedelta(days=6),
            finished_at=NOW - timedelta(days=6) + timedelta(seconds=4),
        ),
        IngestionJob(
            kind=JobKind.MANIFEST,
            source_name="legacy-export.csv",
            status=JobStatus.FAILED,
            params={"format": "csv", "filename": "legacy-export.csv"},
            progress=0,
            total=0,
            stats={},
            error="Could not parse manifest: missing required column 'owner_team'",
            log=[
                {
                    "ts": (NOW - timedelta(days=4)).isoformat(),
                    "level": "error",
                    "message": "Job failed: missing required column 'owner_team'",
                }
            ],
            created_by_id=steward.id,
            created_at=NOW - timedelta(days=4),
            started_at=NOW - timedelta(days=4),
            finished_at=NOW - timedelta(days=4) + timedelta(seconds=1),
        ),
    ]
    session.add_all(jobs)
    await session.flush()


async def seed_all(session: AsyncSession) -> dict[str, int]:
    """Write the whole demo catalogue into an empty database (without indexing it)."""
    teams, users = await seed_people(session)
    datasets = await seed_datasets(session, teams, users)
    edges = await seed_lineage(session, datasets, users)
    await seed_history(session, datasets, users)
    meta = await seed_metrics(session, datasets)
    checks = await seed_quality(session, datasets, meta, users)
    await seed_access_requests(session, datasets, users)
    await seed_dashboards(session, datasets, users)
    await seed_personal(session, users)
    # The full reindex that follows a seed covers everything the outbox would have done.
    await session.execute(update(SearchOutbox).values(processed_at=NOW))
    return {
        "teams": len(teams),
        "users": len(users),
        "datasets": len(datasets),
        "edges": edges,
        "checks": checks,
    }


async def main(reset_first: bool) -> None:
    sm = get_sessionmaker()
    async with sm() as session:
        existing = await session.scalar(select(func.count()).select_from(Dataset))
        if existing and not reset_first:
            print(f"Database already has {existing} datasets; use --reset to re-seed.")
            return
        if reset_first:
            await reset(session)
        counts = await seed_all(session)
        await session.commit()
        print(
            f"Seeded {counts['teams']} teams, {counts['users']} users, "
            f"{counts['datasets']} datasets, {counts['edges']} lineage edges, "
            f"{counts['checks']} quality checks."
        )
    client = search_service.get_client()
    try:
        total = await search_service.reindex_all(sm, client)
        print(f"Indexed {total} datasets into OpenSearch.")
    finally:
        await client.close()
        await dispose_engine()


def cli() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reset", action="store_true", help="truncate all tables first")
    args = parser.parse_args()
    asyncio.run(main(args.reset))
