from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings, loaded from environment variables (prefix-free) or `.env`."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: Literal["development", "test", "production"] = "development"
    app_name: str = "Data Catalog Platform"

    database_url: str = "postgresql+asyncpg://catalog:catalog@localhost:5433/catalog"
    opensearch_url: str = "http://localhost:9201"
    opensearch_index_prefix: str = "catalog"
    redis_url: str = "redis://localhost:6380/0"

    jwt_secret: SecretStr = SecretStr("dev-only-change-me-please-32-bytes-min")
    jwt_algorithm: str = "HS256"
    access_token_ttl_minutes: int = 15
    refresh_token_ttl_days: int = 14
    refresh_cookie_name: str = "dcp_refresh"
    cookie_secure: bool = False

    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:3100"])

    # Named, server-side registered sources the ingestion worker may introspect.
    # Users choose a source by name; they can never supply an arbitrary DSN (prevents SSRF).
    # Format: "name=dsn;name2=dsn2"
    ingestion_sources: str = (
        "sample-warehouse=postgresql://catalog:catalog@localhost:5433/sample_warehouse"
    )
    max_manifest_bytes: int = 2_000_000

    @property
    def ingestion_source_map(self) -> dict[str, str]:
        out: dict[str, str] = {}
        for raw in self.ingestion_sources.split(";"):
            item = raw.strip()
            if not item or "=" not in item:
                continue
            name, dsn = item.split("=", 1)
            out[name.strip()] = dsn.strip()
        return out

    @property
    def datasets_index(self) -> str:
        return f"{self.opensearch_index_prefix}-datasets"


@lru_cache
def get_settings() -> Settings:
    return Settings()
