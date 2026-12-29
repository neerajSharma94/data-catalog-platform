from typing import Any

from app.services.search import (
    SearchParams,
    build_search_body,
    build_suggest_body,
    highlight_prefixes,
    parse_search_response,
    strip_markdown,
)


def _agg_filter(body: dict[str, Any], facet: str) -> dict[str, Any]:
    result: dict[str, Any] = body["aggs"][facet]["filter"]
    return result


def test_empty_query_matches_all_and_sorts_by_popularity() -> None:
    body = build_search_body(SearchParams())
    inner = body["query"]["function_score"]["query"]["bool"]["must"][0]
    assert inner == {"match_all": {}}
    assert body["sort"][0] == {"downstream_count": "desc"}
    assert "highlight" not in body
    assert "post_filter" not in body


def test_text_query_is_fuzzy_and_highlighted() -> None:
    body = build_search_body(SearchParams(q="custmer"))
    should = body["query"]["function_score"]["query"]["bool"]["must"][0]["bool"]["should"]
    multi = should[0]["multi_match"]
    assert multi["fuzziness"] == "AUTO"
    assert any(f.startswith("name^") for f in multi["fields"])
    assert body["highlight"]["encoder"] == "html"  # source text is escaped
    assert body["sort"][0] == "_score"
    assert "did_you_mean" in body["suggest"]


def test_disjunctive_facets_exclude_their_own_filter() -> None:
    body = build_search_body(SearchParams(filters={"domain": ["sales"], "pii": ["true"]}))
    post = body["post_filter"]["bool"]["filter"]
    assert {"terms": {"domain": ["sales"]}} in post
    assert {"terms": {"has_pii": [True]}} in post
    # The domain facet is computed without the domain filter, but with the PII filter...
    domain_filter = _agg_filter(body, "domain")["bool"]["filter"]
    assert domain_filter == [{"terms": {"has_pii": [True]}}]
    # ...and facets with no active filter of their own see every active filter.
    tags_filter = _agg_filter(body, "tags")["bool"]["filter"]
    assert len(tags_filter) == 2


def test_unknown_filters_and_empty_values_are_ignored() -> None:
    body = build_search_body(SearchParams(filters={"bogus": ["x"], "domain": []}))
    assert "post_filter" not in body
    assert _agg_filter(body, "domain") == {"match_all": {}}


def test_pagination_and_explicit_sort() -> None:
    body = build_search_body(SearchParams(q="x", page=3, size=10, sort="updated"))
    assert body["from"] == 20
    assert body["size"] == 10
    assert body["sort"] == [{"updated_at": "desc"}]


def test_updated_since_adds_range_filter() -> None:
    from datetime import UTC, datetime

    body = build_search_body(SearchParams(updated_since=datetime(2026, 1, 1, tzinfo=UTC)))
    filters = body["query"]["function_score"]["query"]["bool"]["filter"]
    assert filters[0]["range"]["updated_at"]["gte"].startswith("2026-01-01")


def test_parse_response_maps_highlight_keys_and_bool_facets() -> None:
    raw = {
        "took": 7,
        "hits": {
            "total": {"value": 1},
            "hits": [
                {
                    "_score": 2.5,
                    "_source": {"id": "1", "title": "Orders"},
                    "highlight": {
                        "title.words": ["<mark>Orders</mark>"],
                        "tags.text": ["<mark>x</mark>"],
                    },
                }
            ],
        },
        "aggregations": {
            "domain": {"values": {"buckets": [{"key": "sales", "doc_count": 1}]}},
            "owner": {"values": {"buckets": []}},
            "tags": {"values": {"buckets": []}},
            "type": {"values": {"buckets": []}},
            "quality": {"values": {"buckets": []}},
            "certified": {
                "values": {"buckets": [{"key": 1, "key_as_string": "true", "doc_count": 1}]}
            },
            "pii": {"values": {"buckets": [{"key": 0, "key_as_string": "false", "doc_count": 1}]}},
        },
    }
    out = parse_search_response(SearchParams(q="orders"), raw)
    assert out["total"] == 1
    assert out["items"][0]["highlights"] == {
        "title": ["<mark>Orders</mark>"],
        "tags": ["<mark>x</mark>"],
    }
    assert out["facets"]["certified"] == [{"value": "true", "count": 1}]
    assert out["facets"]["pii"] == [{"value": "false", "count": 1}]


def test_did_you_mean_offered_when_few_results() -> None:
    raw: dict[str, Any] = {
        "hits": {"total": {"value": 0}, "hits": []},
        "aggregations": {
            f: {"values": {"buckets": []}}
            for f in ["domain", "owner", "tags", "type", "quality", "certified", "pii"]
        },
        "suggest": {
            "did_you_mean": [
                {"text": "ordrs", "options": [{"text": "orders"}]},
                {"text": "daily", "options": []},
            ]
        },
    }
    out = parse_search_response(SearchParams(q="ordrs daily"), raw)
    assert out["did_you_mean"] == "orders daily"


def test_suggest_body_uses_search_as_you_type() -> None:
    body = build_suggest_body("ord", 5)
    mm = body["query"]["function_score"]["query"]["multi_match"]
    assert mm["type"] == "bool_prefix"
    assert "name.sayt._2gram^3" in mm["fields"]
    assert body["size"] == 5


def test_highlight_prefixes_escapes_html() -> None:
    assert highlight_prefixes("Fact: Order <Items>", ["ord", "it"]) == (
        "Fact: <mark>Ord</mark>er &lt;<mark>It</mark>ems&gt;"
    )
    assert highlight_prefixes("a<b", []) == "a&lt;b"
    # Only word starts match.
    assert highlight_prefixes("reorder", ["ord"]) == "reorder"


def test_strip_markdown() -> None:
    md = "# Title\n\nSome **bold** and `code_name`.\n\n| a | b |\n| --- | --- |\n- item\n```sql\nselect 1\n```"
    assert strip_markdown(md) == "Title: Some bold and code_name. item."


def test_strip_markdown_keeps_block_boundaries() -> None:
    md = """A **unified profile** combining
commerce and CRM signals

### Sources
| Signal | Source |
| --- | :--- |
| Orders & lifetime value | `sales.fct_orders` |
| Open tickets | [tickets](https://example.com) |

1. Revenue is recognised on shipment
2. Refunds are _netted_ daily.

> Contains direct identifiers;
> request access through the catalogue
"""
    assert strip_markdown(md) == (
        "A unified profile combining commerce and CRM signals. Sources: "
        "Orders & lifetime value: sales.fct_orders. Open tickets: tickets. "
        "Revenue is recognised on shipment. Refunds are netted daily. "
        "Contains direct identifiers; request access through the catalogue."
    )
    assert "|" not in strip_markdown(md) and "#" not in strip_markdown(md)


def test_strip_markdown_leaves_identifiers_alone() -> None:
    md = "Flagged in `dim_customers.is_test_account`, see sales.fct_orders and **net_amount**."
    assert (
        strip_markdown(md)
        == "Flagged in dim_customers.is_test_account, see sales.fct_orders and net_amount."
    )
