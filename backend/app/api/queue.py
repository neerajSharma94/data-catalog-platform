from typing import Annotated, Any

import structlog
from fastapi import Depends, Request

log = structlog.get_logger(__name__)


class JobQueue:
    """Thin wrapper over the arq pool. Enqueue failures are logged, never raised: indexing has
    the outbox cron as a safety net and job rows stay `queued` so they can be retried."""

    def __init__(self, pool: Any | None) -> None:
        self.pool = pool

    async def enqueue(self, function: str, *args: Any, job_id: str | None = None) -> bool:
        if self.pool is None:
            return False
        try:
            await self.pool.enqueue_job(function, *args, _job_id=job_id)
        except Exception as exc:
            log.warning("queue.enqueue_failed", function=function, error=str(exc))
            return False
        return True

    async def kick_indexer(self) -> None:
        await self.enqueue("index_outbox")


def get_queue(request: Request) -> JobQueue:
    return JobQueue(getattr(request.app.state, "arq", None))


QueueDep = Annotated[JobQueue, Depends(get_queue)]
