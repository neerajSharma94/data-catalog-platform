"""OpenSearch integration: index management, document building, query building and the
outbox drain that keeps the index in sync with Postgres."""

import contextlib
import html
import re
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import structlog
from opensearchpy import AsyncOpenSearch, NotFoundError
from opensearchpy.helpers import async_bulk
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.models import Dataset, LineageEdge, SearchOutbox

log = structlog.get_logger(__name__)

MAX_OUTBOX_ATTEMPTS = 5

INDEX_BODY: dict[str, Any] = {
    "settings": {
        "number_of_shards": 1,
        "number_of_replicas": 0,
        "analysis": {
            "tokenizer": {
                # Split identifiers like `fct_orders_daily` / `customer-360` into words.
                "ident_split": {"type": "pattern", "pattern": "[^\\p{L}\\p{N}]+"},
            },
            "analyzer": {
                "ident": {
                    "type": "custom",
                    "tokenizer": "ident_split",
                    "filter": ["lowercase", "asciifolding"],
                },
                "prose": {"type": "english"},
            },
            "normalizer": {"lower": {"type": "custom", "filter": ["lowercase", "asciifolding"]}},
        },
    },
    "mappings": {
        "dynamic": "strict",
        "properties": {
            "id": {"type": "keyword"},
            "urn": {"type": "keyword", "fields": {"text": {"type": "text", "analyzer": "ident"}}},
            "name": {
                "type": "text",
                "analyzer": "ident",
                "fields": {
                    "keyword": {"type": "keyword", "normalizer": "lower"},
                    "sayt": {"type": "search_as_you_type", "analyzer": "ident"},
                },
            },
            "title": {
                "type": "text",
                "analyzer": "prose",
                "fields": {
                    "sort": {"type": "keyword", "normalizer": "lower"},
                    "words": {"type": "text", "analyzer": "ident"},
                    "sayt": {"type": "search_as_you_type"},
                },
            },
            "description": {"type": "text", "analyzer": "prose"},
            "domain": {"type": "keyword"},
            "owner_team": {"type": "keyword"},
            "owner_team_name": {"type": "keyword"},
            "tags": {"type": "keyword", "fields": {"text": {"type": "text", "analyzer": "ident"}}},
            "dataset_type": {"type": "keyword"},
            "source_system": {"type": "keyword"},
            "update_frequency": {"type": "keyword"},
            "quality_status": {"type": "keyword"},
            "certified": {"type": "boolean"},
            "has_pii": {"type": "boolean"},
            "column_names": {"type": "text", "analyzer": "ident"},
            "column_descriptions": {"type": "text", "analyzer": "prose"},
            "pii_categories": {"type": "keyword"},
            "row_count": {"type": "long"},
            "downstream_count": {"type": "integer"},
            "last_refreshed_at": {"type": "date"},
            "updated_at": {"type": "date"},
            "created_at": {"type": "date"},
        },
    },
}

# facet name -> (document field, kind)
FACETS: dict[str, tuple[str, str]] = {
    "domain": ("domain", "terms"),
    "owner": ("owner_team", "terms"),
    "tags": ("tags", "terms"),
    "type": ("dataset_type", "terms"),
    "quality": ("quality_status", "terms"),
    "certified": ("certified", "bool"),
    "pii": ("has_pii", "bool"),
}

SORTS: dict[str, list[Any]] = {
    "relevance": ["_score", {"title.sort": "asc"}],
    "name": [{"title.sort": "asc"}],
    "updated": [{"updated_at": "desc"}],
    "rows": [{"row_count": {"order": "desc", "missing": "_last"}}],
    "popularity": [{"downstream_count": "desc"}, "_score"],
}

HIGHLIGHT: dict[str, Any] = {
    # encoder=html escapes the source text so only our <mark> tags reach the browser.
    "encoder": "html",
    "pre_tags": ["<mark>"],
    "post_tags": ["</mark>"],
    "fields": {
        "title.words": {"number_of_fragments": 0},
        "name": {"number_of_fragments": 0},
        "description": {"fragment_size": 180, "number_of_fragments": 1},
        "column_names": {"number_of_fragments": 3, "fragment_size": 40},
        "tags.text": {"number_of_fragments": 0},
    },
}


# Present highlight keys by logical field name rather than sub-field.
HIGHLIGHT_KEYS = {"title.words": "title", "tags.text": "tags"}


def get_client() -> AsyncOpenSearch:
    settings = get_settings()
    return AsyncOpenSearch(hosts=[settings.opensearch_url], timeout=20, max_retries=2)


# --------------------------------------------------------------------------- index management


async def ensure_index(client: AsyncOpenSearch) -> str:
    """Make sure the read/write alias exists, creating a first physical index if needed."""
    alias = get_settings().datasets_index
    if await client.indices.exists_alias(name=alias):
        return alias
    physical = f"{alias}-{datetime.now(UTC):%Y%m%d%H%M%S%f}"
    await client.indices.create(index=physical, body=INDEX_BODY)
    await client.indices.put_alias(index=physical, name=alias)
    return alias


def build_document(dataset: Dataset, downstream_count: int) -> dict[str, Any]:
    return {
        "id": str(dataset.id),
        "urn": dataset.urn,
        "name": dataset.name,
        "title": dataset.title,
        "description": strip_markdown(dataset.description),
        "domain": dataset.domain,
        "owner_team": dataset.owner_team.slug,
        "owner_team_name": dataset.owner_team.name,
        "tags": list(dataset.tags or []),
        "dataset_type": dataset.dataset_type.value,
        "source_system": dataset.source_system,
        "update_frequency": dataset.update_frequency.value,
        "quality_status": dataset.quality_status.value,
        "certified": dataset.certified,
        "has_pii": dataset.has_pii,
        "column_names": [c.name for c in dataset.columns],
        "column_descriptions": [c.description for c in dataset.columns if c.description],
        "pii_categories": sorted({c.pii_category for c in dataset.columns if c.pii_category}),
        "row_count": dataset.row_count,
        "downstream_count": downstream_count,
        "last_refreshed_at": dataset.last_refreshed_at.isoformat()
        if dataset.last_refreshed_at
        else None,
        "updated_at": dataset.updated_at.isoformat(),
        "created_at": dataset.created_at.isoformat(),
    }


async def _downstream_counts(session: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not ids:
        return {}
    rows = await session.execute(
        select(LineageEdge.upstream_id, func.count())
        .where(LineageEdge.upstream_id.in_(ids))
        .group_by(LineageEdge.upstream_id)
    )
    return {r[0]: int(r[1]) for r in rows}


async def _bulk_actions(
    session: AsyncSession, index: str, upserts: list[uuid.UUID], deletes: list[uuid.UUID]
) -> list[dict[str, Any]]:
    actions: list[dict[str, Any]] = []
    if upserts:
        datasets = (await session.scalars(select(Dataset).where(Dataset.id.in_(upserts)))).all()
        counts = await _downstream_counts(session, [d.id for d in datasets])
        found = set()
        for d in datasets:
            found.add(d.id)
            actions.append(
                {
                    "_op_type": "index",
                    "_index": index,
                    "_id": str(d.id),
                    "_source": build_document(d, counts.get(d.id, 0)),
                }
            )
        deletes = deletes + [i for i in upserts if i not in found]
    actions.extend({"_op_type": "delete", "_index": index, "_id": str(i)} for i in deletes)
    return actions


async def drain_outbox(
    sessionmaker: async_sessionmaker[AsyncSession],
    client: AsyncOpenSearch,
    *,
    batch_size: int = 500,
) -> int:
    """Index pending outbox rows. Safe to run concurrently (rows are claimed with
    FOR UPDATE SKIP LOCKED). Returns the number of outbox rows processed."""
    index = await ensure_index(client)
    processed = 0
    while True:
        async with sessionmaker() as session, session.begin():
            rows = (
                await session.scalars(
                    select(SearchOutbox)
                    .where(SearchOutbox.processed_at.is_(None))
                    .order_by(SearchOutbox.id)
                    .limit(batch_size)
                    .with_for_update(skip_locked=True)
                )
            ).all()
            if not rows:
                return processed
            # Collapse duplicates: the last op per dataset wins.
            latest: dict[uuid.UUID, str] = {}
            for row in rows:
                latest[row.dataset_id] = row.op
            upserts = [i for i, op in latest.items() if op == "upsert"]
            deletes = [i for i, op in latest.items() if op == "delete"]
            now = datetime.now(UTC)
            try:
                actions = await _bulk_actions(session, index, upserts, deletes)
                await async_bulk(client, actions, ignore_status=(404,), refresh=False)
            except Exception as exc:
                log.warning("outbox.index_failed", error=str(exc), rows=len(rows))
                for row in rows:
                    row.attempts += 1
                    row.last_error = str(exc)[:2000]
                    if row.attempts >= MAX_OUTBOX_ATTEMPTS:
                        row.processed_at = now  # park it; visible via last_error
                return processed
            ids = [r.id for r in rows]
            await session.execute(
                update(SearchOutbox).where(SearchOutbox.id.in_(ids)).values(processed_at=now)
            )
            processed += len(rows)
            await client.indices.refresh(index=index)


async def reindex_all(
    sessionmaker: async_sessionmaker[AsyncSession],
    client: AsyncOpenSearch,
    *,
    batch_size: int = 200,
) -> int:
    """Zero-downtime rebuild: write a fresh physical index, then atomically swap the alias.
    Datasets changed while the rebuild ran are re-applied after the swap."""
    alias = get_settings().datasets_index
    await ensure_index(client)
    started = datetime.now(UTC)
    physical = f"{alias}-{started:%Y%m%d%H%M%S%f}"
    await client.indices.create(index=physical, body=INDEX_BODY)

    total = 0
    async with sessionmaker() as session:
        ids = list((await session.scalars(select(Dataset.id).order_by(Dataset.id))).all())
        for start in range(0, len(ids), batch_size):
            chunk = ids[start : start + batch_size]
            actions = await _bulk_actions(session, physical, chunk, [])
            await async_bulk(client, actions)
            total += len(chunk)
    await client.indices.refresh(index=physical)

    current = await client.indices.get_alias(name=alias)
    old_indices = list(current.keys())
    await client.indices.update_aliases(
        body={
            "actions": [
                *({"remove": {"index": i, "alias": alias}} for i in old_indices),
                {"add": {"index": physical, "alias": alias}},
            ]
        }
    )
    for old in old_indices:
        with contextlib.suppress(NotFoundError):
            await client.indices.delete(index=old)

    async with sessionmaker() as session:
        changed = list(
            (await session.scalars(select(Dataset.id).where(Dataset.updated_at >= started))).all()
        )
        if changed:
            actions = await _bulk_actions(session, alias, changed, [])
            await async_bulk(client, actions)
    await client.indices.refresh(index=alias)
    return total


# --------------------------------------------------------------------------- querying


@dataclass
class SearchParams:
    q: str = ""
    filters: dict[str, list[str]] = field(default_factory=dict)
    sort: str = "relevance"
    page: int = 1
    size: int = 20
    updated_since: datetime | None = None


def _facet_filter(facet: str, values: list[str]) -> dict[str, Any]:
    fieldname, kind = FACETS[facet]
    if kind == "bool":
        return {"terms": {fieldname: [v.lower() == "true" for v in values]}}
    return {"terms": {fieldname: values}}


def _text_query(q: str) -> dict[str, Any]:
    if not q.strip():
        return {"match_all": {}}
    return {
        "bool": {
            "should": [
                {
                    "multi_match": {
                        "query": q,
                        "type": "best_fields",
                        "fields": [
                            "name^4",
                            "title^3",
                            "title.words^3",
                            "tags.text^2.5",
                            "urn.text^2",
                            "column_names^1.5",
                            "description",
                            "column_descriptions^0.5",
                            "owner_team_name",
                        ],
                        "fuzziness": "AUTO",
                        "prefix_length": 1,
                        "operator": "or",
                        "minimum_should_match": "2<75%",
                    }
                },
                {
                    "multi_match": {
                        "query": q,
                        "type": "phrase",
                        "fields": ["title^4", "description"],
                        "slop": 2,
                    }
                },
                {"term": {"name.keyword": {"value": q.strip().lower(), "boost": 20}}},
            ],
            "minimum_should_match": 1,
        }
    }


def build_search_body(params: SearchParams) -> dict[str, Any]:
    """Disjunctive faceting: each facet's counts are computed with every *other* active
    filter applied (so selecting a domain still shows counts for other domains), while the
    hits themselves are narrowed by all filters via post_filter."""
    active = {k: v for k, v in params.filters.items() if k in FACETS and v}
    filter_clauses = {k: _facet_filter(k, v) for k, v in active.items()}

    base_filters: list[dict[str, Any]] = []
    if params.updated_since is not None:
        base_filters.append({"range": {"updated_at": {"gte": params.updated_since.isoformat()}}})

    scored = {
        "function_score": {
            "query": {"bool": {"must": [_text_query(params.q)], "filter": base_filters}},
            "functions": [
                {"filter": {"term": {"certified": True}}, "weight": 1.5},
                {"filter": {"term": {"quality_status": "failing"}}, "weight": 0.8},
                {
                    "field_value_factor": {
                        "field": "downstream_count",
                        "modifier": "log2p",
                        "missing": 0,
                    }
                },
            ],
            "score_mode": "multiply",
            "boost_mode": "multiply",
        }
    }

    aggs: dict[str, Any] = {}
    for facet, (fieldname, kind) in FACETS.items():
        others = [c for k, c in filter_clauses.items() if k != facet]
        size = 2 if kind == "bool" else 30
        aggs[facet] = {
            "filter": {"bool": {"filter": others}} if others else {"match_all": {}},
            "aggs": {"values": {"terms": {"field": fieldname, "size": size}}},
        }

    sort_key = params.sort if params.sort in SORTS else "relevance"
    if sort_key == "relevance" and not params.q.strip():
        sort_key = "popularity"

    body: dict[str, Any] = {
        "query": scored,
        "aggs": aggs,
        "sort": SORTS[sort_key],
        "from": (params.page - 1) * params.size,
        "size": params.size,
        "track_total_hits": True,
        "_source": {"excludes": ["column_descriptions"]},
    }
    if filter_clauses:
        body["post_filter"] = {"bool": {"filter": list(filter_clauses.values())}}
    if params.q.strip():
        body["highlight"] = HIGHLIGHT
        body["suggest"] = {
            "text": params.q,
            "did_you_mean": {
                "term": {"field": "name", "suggest_mode": "popular", "min_word_length": 3}
            },
        }
    return body


def _did_you_mean(q: str, suggest: dict[str, Any] | None) -> str | None:
    if not suggest:
        return None
    changed = False
    words: list[str] = []
    for entry in suggest.get("did_you_mean", []):
        options = entry.get("options") or []
        if options:
            words.append(options[0]["text"])
            changed = True
        else:
            words.append(entry["text"])
    corrected = " ".join(words)
    return corrected if changed and corrected.lower() != q.strip().lower() else None


def parse_search_response(params: SearchParams, raw: dict[str, Any]) -> dict[str, Any]:
    hits = []
    for h in raw["hits"]["hits"]:
        src = h["_source"]
        highlights = {HIGHLIGHT_KEYS.get(k, k): v for k, v in (h.get("highlight") or {}).items()}
        hits.append({**src, "score": h.get("_score"), "highlights": highlights})
    facets: dict[str, list[dict[str, Any]]] = {}
    for facet, (_, kind) in FACETS.items():
        buckets = raw["aggregations"][facet]["values"]["buckets"]
        facets[facet] = [
            {
                "value": (
                    (
                        "true"
                        if b.get("key_as_string") == "true" or b["key"] in (1, True)
                        else "false"
                    )
                    if kind == "bool"
                    else b["key"]
                ),
                "count": b["doc_count"],
            }
            for b in buckets
        ]
    return {
        "total": raw["hits"]["total"]["value"],
        "page": params.page,
        "size": params.size,
        "took_ms": raw.get("took", 0),
        "items": hits,
        "facets": facets,
        "did_you_mean": _did_you_mean(params.q, raw.get("suggest"))
        if not hits or len(hits) < 3
        else None,
    }


async def search(client: AsyncOpenSearch, params: SearchParams) -> dict[str, Any]:
    index = get_settings().datasets_index
    raw = await client.search(index=index, body=build_search_body(params))
    return parse_search_response(params, raw)


def build_suggest_body(prefix: str, size: int = 8) -> dict[str, Any]:
    return {
        "size": size,
        "_source": ["id", "urn", "name", "title", "domain", "certified", "owner_team_name"],
        "query": {
            "function_score": {
                "query": {
                    "multi_match": {
                        "query": prefix,
                        "type": "bool_prefix",
                        "fields": [
                            "title.sayt^2",
                            "title.sayt._2gram^2",
                            "title.sayt._3gram^2",
                            "name.sayt^3",
                            "name.sayt._2gram^3",
                            "name.sayt._3gram^3",
                        ],
                        "fuzziness": "AUTO",
                        "prefix_length": 1,
                    }
                },
                "functions": [
                    {"filter": {"term": {"certified": True}}, "weight": 1.3},
                    {
                        "field_value_factor": {
                            "field": "downstream_count",
                            "modifier": "log2p",
                            "missing": 0,
                        }
                    },
                ],
                "boost_mode": "multiply",
            }
        },
    }


async def suggest(client: AsyncOpenSearch, prefix: str, size: int = 8) -> list[dict[str, Any]]:
    if not prefix.strip():
        return []
    index = get_settings().datasets_index
    raw = await client.search(index=index, body=build_suggest_body(prefix, size))
    tokens = [t for t in re.split(r"[^\w]+", prefix.lower()) if t]
    return [
        {
            **h["_source"],
            "title_highlight": highlight_prefixes(h["_source"]["title"], tokens),
            "name_highlight": highlight_prefixes(h["_source"]["name"], tokens),
        }
        for h in raw["hits"]["hits"]
    ]


def highlight_prefixes(value: str, tokens: list[str]) -> str:
    """HTML-escape `value` and wrap word prefixes matching any token in <mark>."""
    if not tokens:
        return html.escape(value)
    pattern = re.compile(
        r"(?<![A-Za-z0-9])("
        + "|".join(re.escape(t) for t in sorted(tokens, key=len, reverse=True))
        + ")",
        re.IGNORECASE,
    )
    out: list[str] = []
    last = 0
    for m in pattern.finditer(value):
        out.append(html.escape(value[last : m.start()]))
        out.append(f"<mark>{html.escape(m.group(0))}</mark>")
        last = m.end()
    out.append(html.escape(value[last:]))
    return "".join(out)


_INLINE_MD = [
    (re.compile(r"!?\[([^\]]*)\]\([^)]*\)"), r"\1"),
    (re.compile(r"\*{1,3}(\S(?:.*?\S)?)\*{1,3}"), r"\1"),
    # Underscore emphasis only at word boundaries, so snake_case identifiers survive.
    (re.compile(r"(?<!\w)_{1,3}(\S(?:.*?\S)?)_{1,3}(?!\w)"), r"\1"),
    (re.compile(r"~~(.+?)~~"), r"\1"),
    (re.compile(r"<[^>]+>"), ""),
]
_CODE_SPAN = re.compile(r"(`[^`]*`)")
_FENCE = re.compile(r"^\s*(```|~~~).*?^\s*\1\s*$", re.DOTALL | re.MULTILINE)
_HEADING = re.compile(r"^#{1,6}\s+(.+?)[\s#]*$")
_LIST_ITEM = re.compile(r"^(?:[-*+]|\d+[.)])\s+(.*)$")
_QUOTE = re.compile(r"^>\s?")
_TABLE_RULE = re.compile(r"^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$")
_HR = re.compile(r"^([-*_])(\s*\1){2,}$")


def _inline(text: str) -> str:
    parts = []
    for segment in _CODE_SPAN.split(text):
        if segment.startswith("`") and segment.endswith("`") and len(segment) > 1:
            parts.append(segment[1:-1])  # code spans are kept verbatim
            continue
        plain = segment
        for pattern, repl in _INLINE_MD:
            plain = pattern.sub(repl, plain)
        parts.append(plain)
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def _sentence(text: str) -> str:
    return text if not text or text[-1] in ".!?:;" else f"{text}."


def strip_markdown(text: str) -> str:
    """Plain-text version of a markdown description for indexing and snippets.

    Block structure is turned into punctuation so snippets read as prose: headings end
    with a colon, list items and table rows become separate sentences ("Open tickets:
    customer.fct_support_tickets."), table header rows are dropped and code blocks removed.
    """
    lines = _FENCE.sub("\n", text).splitlines()
    blocks: list[str] = []
    paragraph: list[str] = []

    def flush() -> None:
        if paragraph:
            blocks.append(_sentence(_inline(" ".join(paragraph))))
            paragraph.clear()

    for i, raw in enumerate(lines):
        line = _QUOTE.sub("", raw.strip()).strip()
        if not line or _HR.match(line) or _TABLE_RULE.match(line):
            flush()
            continue
        if line.startswith("|") or line.count("|") >= 2:
            flush()
            nxt = lines[i + 1].strip() if i + 1 < len(lines) else ""
            if _TABLE_RULE.match(nxt):
                continue  # header row: column names add nothing to a snippet
            cells = [c for c in (_inline(c) for c in line.strip("|").split("|")) if c]
            if cells:
                row = cells[0] if len(cells) == 1 else f"{cells[0]}: {', '.join(cells[1:])}"
                blocks.append(_sentence(row))
            continue
        if heading := _HEADING.match(line):
            flush()
            blocks.append(_inline(heading.group(1)).rstrip(":") + ":")
            continue
        if item := _LIST_ITEM.match(line):
            flush()
            blocks.append(_sentence(_inline(item.group(1))))
            continue
        paragraph.append(line)
    flush()
    return " ".join(b for b in blocks if b)
