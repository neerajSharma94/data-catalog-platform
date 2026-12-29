import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

import structlog
from arq import create_pool
from arq.connections import RedisSettings
from fastapi import APIRouter, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import ORJSONResponse
from sqlalchemy import text

from app.api import (
    access,
    admin,
    auth,
    dashboards,
    datasets,
    ingestion,
    lineage,
    me,
    quality,
    search,
)
from app.core.config import get_settings
from app.core.db import dispose_engine, get_sessionmaker
from app.core.errors import install_error_handlers
from app.core.logging import configure_logging
from app.services.search import ensure_index, get_client

log = structlog.get_logger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    configure_logging()
    settings = get_settings()
    app.state.opensearch = get_client()
    try:
        await ensure_index(app.state.opensearch)
    except Exception as exc:
        log.warning("startup.opensearch_unavailable", error=str(exc))
    try:
        app.state.arq = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    except Exception as exc:
        log.warning("startup.redis_unavailable", error=str(exc))
        app.state.arq = None
    yield
    await app.state.opensearch.close()
    if app.state.arq is not None:
        await app.state.arq.aclose()
    await dispose_engine()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Data Catalog Platform API",
        version="0.1.0",
        description=(
            "Register, search and govern datasets: catalogue, lineage, ingestion, "
            "quality checks, dashboards and access workflow."
        ),
        lifespan=lifespan,
        default_response_class=ORJSONResponse,
        docs_url="/api/docs",
        redoc_url="/api/redoc",
        openapi_url="/api/openapi.json",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def timing(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        start = time.perf_counter()
        response = await call_next(request)
        response.headers["Server-Timing"] = f"app;dur={(time.perf_counter() - start) * 1000:.1f}"
        return response

    install_error_handlers(app)

    api = APIRouter(prefix="/api")
    for module in (
        auth,
        datasets,
        search,
        lineage,
        ingestion,
        dashboards,
        access,
        quality,
        admin,
        me,
    ):
        api.include_router(module.router)

    @api.get("/healthz", tags=["ops"])
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @api.get("/readyz", tags=["ops"])
    async def readyz(request: Request) -> dict[str, Any]:
        checks: dict[str, str] = {}
        try:
            async with get_sessionmaker()() as session:
                await session.execute(text("SELECT 1"))
            checks["postgres"] = "ok"
        except Exception as exc:
            checks["postgres"] = f"error: {type(exc).__name__}"
        try:
            await request.app.state.opensearch.cluster.health()
            checks["opensearch"] = "ok"
        except Exception as exc:
            checks["opensearch"] = f"error: {type(exc).__name__}"
        try:
            await request.app.state.arq.ping()
            checks["redis"] = "ok"
        except Exception as exc:
            checks["redis"] = f"error: {type(exc).__name__}"
        return {
            "status": "ok" if all(v == "ok" for v in checks.values()) else "degraded",
            "checks": checks,
        }

    app.include_router(api)
    return app


app = create_app()
