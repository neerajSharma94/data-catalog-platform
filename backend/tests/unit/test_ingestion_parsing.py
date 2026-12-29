import json
import uuid

import pytest
from pydantic import ValidationError

from app.models.enums import DatasetType
from app.services.ingestion import (
    ManifestEntry,
    detect_pii,
    discovered_from_postgres,
    humanise,
    parse_manifest,
)


@pytest.mark.parametrize(
    ("column", "category"),
    [
        ("email", "contact"),
        ("customer_e_mail", "contact"),
        ("phone_number", "contact"),
        ("first_name", "identity"),
        ("date_of_birth", "identity"),
        ("shipping_address", "location"),
        ("ip_address", "online_identifier"),
        ("card_number", "financial"),
        ("order_total", None),
        ("created_at", None),
    ],
)
def test_detect_pii(column: str, category: str | None) -> None:
    assert detect_pii(column) == category


def test_humanise() -> None:
    assert humanise("fct_order_items") == "Fact: Order Items"
    assert humanise("stg_customers") == "Staging: Customers"
    assert humanise("daily-revenue") == "Daily Revenue"
    assert humanise("ticket_sla") == "Ticket SLA"
    assert humanise("customer_id") == "Customer ID"
    assert humanise("stg_gl_entries") == "Staging: GL Entries"
    assert humanise("sales_kpis_weekly") == "Sales KPIs Weekly"
    assert humanise("agg_channel_roi") == "Aggregate: Channel ROI"
    assert humanise("gdpr_subject_requests") == "GDPR Subject Requests"
    assert humanise("campaigns") == "Campaigns"
    assert humanise("tax_liability_by_region") == "Tax Liability by Region"
    assert humanise("voice_of_customer_topics") == "Voice of Customer Topics"


def test_manifest_csv_shorthand() -> None:
    content = (
        "name,domain,owner_team,source_system,schema,tags,columns,upstream\n"
        "orders,sales,commerce,shop,public,core;gold,id:bigint;email:text,shop.public.customers\n"
    )
    rows = parse_manifest(content, "csv")
    entry = ManifestEntry.model_validate(rows[0])
    assert entry.urn == "shop.public.orders"
    assert entry.tags == ["core", "gold"]
    assert [(c.name, c.type) for c in entry.columns] == [("id", "bigint"), ("email", "text")]
    assert entry.upstream == ["shop.public.customers"]


def test_manifest_json_forms() -> None:
    as_obj = json.dumps({"datasets": [{"name": "a"}]})
    as_list = json.dumps([{"name": "a"}, {"name": "b"}])
    assert len(parse_manifest(as_obj, "json")) == 1
    assert len(parse_manifest(as_list, "json")) == 2
    with pytest.raises(ValueError, match="must be a list"):
        parse_manifest(json.dumps({"datasets": "nope"}), "json")
    with pytest.raises(ValueError, match="Unsupported"):
        parse_manifest("", "xml")


def test_manifest_entry_validation() -> None:
    with pytest.raises(ValidationError):
        ManifestEntry.model_validate(
            {"name": "", "domain": "x", "owner_team": "t", "source_system": "s"}
        )
    with pytest.raises(ValidationError):
        ManifestEntry.model_validate(
            {
                "name": "a",
                "domain": "x",
                "owner_team": "t",
                "source_system": "s",
                "update_frequency": "every-full-moon",
            }
        )


def test_discovered_from_postgres_builds_datasets_and_view_lineage() -> None:
    meta = {
        "schemas": ["sales"],
        "tables": [
            {
                "table_schema": "sales",
                "table_name": "orders",
                "table_type": "BASE TABLE",
                "comment": "Orders",
                "row_estimate": 42,
            },
            {
                "table_schema": "sales",
                "table_name": "daily_revenue",
                "table_type": "VIEW",
                "comment": None,
                "row_estimate": 0,
            },
        ],
        "columns": [
            {
                "table_schema": "sales",
                "table_name": "orders",
                "column_name": "order_id",
                "data_type": "bigint",
                "is_nullable": "NO",
                "comment": "pk",
                "is_pk": True,
            },
            {
                "table_schema": "sales",
                "table_name": "orders",
                "column_name": "email",
                "data_type": "text",
                "is_nullable": "YES",
                "comment": None,
                "is_pk": False,
            },
        ],
        "view_deps": [
            {
                "view_schema": "sales",
                "view_name": "daily_revenue",
                "table_schema": "sales",
                "table_name": "orders",
            }
        ],
    }
    team = uuid.uuid4()
    items = {i.urn: i for i in discovered_from_postgres("wh", meta, team, ["finance"])}
    orders = items["wh.sales.orders"]
    assert orders.row_count == 42
    assert orders.payload.domain == "sales"
    assert orders.payload.tags == ["finance", "ingested"]
    email = next(c for c in orders.payload.columns if c.name == "email")
    assert email.is_pii and email.pii_category == "contact"
    pk = next(c for c in orders.payload.columns if c.name == "order_id")
    assert pk.is_primary_key and not pk.nullable
    view = items["wh.sales.daily_revenue"]
    assert view.payload.dataset_type == DatasetType.VIEW
    assert view.row_count is None
    assert view.upstream_urns == ["wh.sales.orders"]
