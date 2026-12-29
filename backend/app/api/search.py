from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, Request
from opensearchpy import AsyncOpenSearch
from pydantic import BaseModel

from app.core.deps import CurrentUser
from app.core.errors import AppError
from app.services import search as search_service

router = APIRouter(tags=["search"])


class SearchUnavailableError(AppError):
    status_code = 503
    code = "search_unavailable"


class FacetValue(BaseModel):
    value: str
    count: int


class SearchHit(BaseModel):
    id: str
    urn: str
    name: str
    title: str
    description: str
    domain: str
    owner_team: str
    owner_team_name: str
    tags: list[str]
    dataset_type: str
    source_system: str
    update_frequency: str
    quality_status: str
    certified: bool
    has_pii: bool
    column_names: list[str]
    row_count: int | None
    downstream_count: int
    last_refreshed_at: datetime | None
    updated_at: datetime
    score: float | None
    highlights: dict[str, list[str]]


class SearchResponse(BaseModel):
    total: int
    page: int
    size: int
    took_ms: int
    items: list[SearchHit]
    facets: dict[str, list[FacetValue]]
    did_you_mean: str | None


class Suggestion(BaseModel):
    id: str
    urn: str
    name: str
    title: str
    domain: str
    certified: bool
    owner_team_name: str
    title_highlight: str | None
    name_highlight: str | None


def _client(request: Request) -> AsyncOpenSearch:
    client: AsyncOpenSearch = request.app.state.opensearch
    return client


@router.get("/search")
async def search(
    request: Request,
    _: CurrentUser,
    q: Annotated[str, Query(max_length=200)] = "",
    domain: Annotated[list[str], Query()] = [],  # noqa: B006
    owner: Annotated[list[str], Query()] = [],  # noqa: B006
    tags: Annotated[list[str], Query()] = [],  # noqa: B006
    type_: Annotated[list[str], Query(alias="type")] = [],  # noqa: B006
    quality: Annotated[list[str], Query()] = [],  # noqa: B006
    certified: Annotated[list[Literal["true", "false"]], Query()] = [],  # noqa: B006
    pii: Annotated[list[Literal["true", "false"]], Query()] = [],  # noqa: B006
    sort: Literal["relevance", "name", "updated", "rows", "popularity"] = "relevance",
    page: Annotated[int, Query(ge=1, le=500)] = 1,
    size: Annotated[int, Query(ge=1, le=50)] = 20,
) -> SearchResponse:
    params = search_service.SearchParams(
        q=q,
        filters={
            "domain": domain,
            "owner": owner,
            "tags": tags,
            "type": type_,
            "quality": quality,
            "certified": list(certified),
            "pii": list(pii),
        },
        sort=sort,
        page=page,
        size=size,
    )
    try:
        result: dict[str, Any] = await search_service.search(_client(request), params)
    except Exception as exc:
        raise SearchUnavailableError(
            f"Search is temporarily unavailable: {type(exc).__name__}"
        ) from exc
    return SearchResponse.model_validate(result)


@router.get("/search/suggest")
async def suggest(
    request: Request,
    _: CurrentUser,
    q: Annotated[str, Query(max_length=100)] = "",
    size: Annotated[int, Query(ge=1, le=15)] = 8,
) -> list[Suggestion]:
    try:
        rows = await search_service.suggest(_client(request), q, size)
    except Exception as exc:
        raise SearchUnavailableError("Suggestions unavailable") from exc
    return [Suggestion.model_validate(r) for r in rows]
