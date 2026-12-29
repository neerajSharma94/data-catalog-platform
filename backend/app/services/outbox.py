import uuid
from collections.abc import Iterable

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import SearchOutbox


def enqueue_index(
    session: AsyncSession, dataset_ids: Iterable[uuid.UUID], op: str = "upsert"
) -> None:
    """Record that these datasets must be (re)indexed. Lives in the caller's transaction."""
    for dataset_id in dataset_ids:
        session.add(SearchOutbox(dataset_id=dataset_id, op=op))
