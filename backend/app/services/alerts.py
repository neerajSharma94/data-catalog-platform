"""Saved-search alerts: notify users when datasets matching their saved search are
created or updated."""

from datetime import UTC, datetime, timedelta

from opensearchpy import AsyncOpenSearch
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Notification, SavedSearch
from app.services.search import SearchParams, search


def search_link(saved: SavedSearch) -> str:
    from urllib.parse import urlencode

    pairs: list[tuple[str, str]] = []
    if saved.query:
        pairs.append(("q", saved.query))
    for key, values in sorted(saved.filters.items()):
        pairs.extend((key, v) for v in values)
    return "/search" + (f"?{urlencode(pairs)}" if pairs else "")


async def evaluate_saved_searches(
    session: AsyncSession, client: AsyncOpenSearch, *, now: datetime | None = None
) -> int:
    """Returns the number of notifications created."""
    now = now or datetime.now(UTC)
    created = 0
    saved_searches = (
        await session.scalars(select(SavedSearch).where(SavedSearch.alert_enabled.is_(True)))
    ).all()
    for saved in saved_searches:
        since = saved.last_checked_at or (now - timedelta(days=1))
        result = await search(
            client,
            SearchParams(
                q=saved.query, filters=saved.filters, size=5, updated_since=since, sort="updated"
            ),
        )
        saved.last_checked_at = now
        saved.last_match_count = result["total"]
        if result["total"] == 0:
            continue
        plural = "es" if result["total"] != 1 else ""
        titles = ", ".join(h["title"] for h in result["items"][:3])
        more = result["total"] - min(3, len(result["items"]))
        session.add(
            Notification(
                user_id=saved.user_id,
                kind="saved_search",
                title=f"{result['total']} new or updated match{plural} for “{saved.name}”",
                body=titles + (f" and {more} more" if more > 0 else ""),
                link=search_link(saved),
            )
        )
        created += 1
    return created
