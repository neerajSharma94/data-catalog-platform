"""arq worker: search indexing, ingestion, quality checks and saved-search alerts."""

import uuid
from datetime import UTC, datetime
from typing import Any

import structlog
from arq import cron
from arq.connections import RedisSettings

from app.core.config import get_settings
from app.core.db import dispose_engine, get_sessionmaker
from app.core.logging import configure_logging
from app.models import IngestionJob
from app.models.enums import JobStatus
from app.services import alerts, ingestion, quality, search

log = structlog.get_logger(__name__)


async def startup(ctx: dict[str, Any]) -> None:
    configure_logging()
    ctx["sessionmaker"] = get_sessionmaker()
    ctx["os"] = search.get_client()
    await search.ensure_index(ctx["os"])
    log.info("worker.started")


async def shutdown(ctx: dict[str, Any]) -> None:
    await ctx["os"].close()
    await dispose_engine()


async def index_outbox(ctx: dict[str, Any]) -> int:
    n = await search.drain_outbox(ctx["sessionmaker"], ctx["os"])
    if n:
        log.info("outbox.drained", rows=n)
    return n


async def run_ingestion(ctx: dict[str, Any], job_id: str) -> str:
    status = await ingestion.run_job(ctx["sessionmaker"], uuid.UUID(job_id))
    await index_outbox(ctx)
    return status.value


async def reindex(ctx: dict[str, Any], job_id: str) -> int:
    sm = ctx["sessionmaker"]
    async with sm() as session:
        job = await session.get(IngestionJob, uuid.UUID(job_id))
        assert job is not None
        job.status = JobStatus.RUNNING
        job.started_at = datetime.now(UTC)
        job.log = [
            {
                "ts": datetime.now(UTC).isoformat(),
                "level": "info",
                "message": "Rebuilding search index",
            }
        ]
        await session.commit()
        try:
            total = await search.reindex_all(sm, ctx["os"])
        except Exception as exc:
            job.status = JobStatus.FAILED
            job.error = str(exc)[:2000]
            job.finished_at = datetime.now(UTC)
            await session.commit()
            raise
        job.status = JobStatus.SUCCEEDED
        job.total = job.progress = total
        job.stats = {"indexed": total}
        job.finished_at = datetime.now(UTC)
        job.log = [
            *job.log,
            {
                "ts": datetime.now(UTC).isoformat(),
                "level": "info",
                "message": f"Indexed {total} datasets into a fresh index and swapped the alias",
            },
        ]
        await session.commit()
        return total


async def run_quality_checks(ctx: dict[str, Any], dataset_id: str | None = None) -> int:
    async with ctx["sessionmaker"]() as session:
        ids = [uuid.UUID(dataset_id)] if dataset_id else None
        n = await quality.run_all_checks(session, dataset_ids=ids)
        await session.commit()
    await index_outbox(ctx)
    return n


async def evaluate_alerts(ctx: dict[str, Any]) -> int:
    async with ctx["sessionmaker"]() as session:
        n = await alerts.evaluate_saved_searches(session, ctx["os"])
        await session.commit()
    return n


class WorkerSettings:
    functions = [index_outbox, run_ingestion, reindex, run_quality_checks, evaluate_alerts]
    cron_jobs = [
        # Safety net: the API enqueues index_outbox after every write, this catches anything missed.
        cron(index_outbox, second={0, 15, 30, 45}, run_at_startup=True),
        cron(run_quality_checks, minute={0, 15, 30, 45}),
        cron(evaluate_alerts, minute=set(range(0, 60, 5))),
    ]
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    on_startup = startup
    on_shutdown = shutdown
    max_jobs = 8
    job_timeout = 900
    keep_result = 300
