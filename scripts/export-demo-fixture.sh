#!/usr/bin/env bash
# Regenerate frontend/src/demo/fixture.json from the real seed script.
#
# Starts a throwaway Postgres (with the sample warehouse used by ingestion), runs the
# migrations and the seed, exports the result and removes the container again.
# Requires Docker and the backend virtualenv (cd backend && uv sync).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${FIXTURE_PG_PORT:-3101}"
NAME="dcp-fixture-pg-$$"
PYTHON="${PYTHON:-$ROOT/backend/.venv/bin/python}"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$NAME" \
  -e POSTGRES_USER=catalog -e POSTGRES_PASSWORD=catalog -e POSTGRES_DB=catalog \
  -p "127.0.0.1:$PORT:5432" \
  -v "$ROOT/infra/postgres/init:/docker-entrypoint-initdb.d:ro" \
  postgres:18-alpine >/dev/null

echo "Waiting for Postgres on port $PORT..."
# The image runs the init scripts on a temporary server first; wait for the real one.
until docker logs "$NAME" 2>&1 | grep -q "PostgreSQL init process complete"; do sleep 1; done
until docker exec "$NAME" psql -U catalog -d sample_warehouse -c "select 1" >/dev/null 2>&1; do sleep 1; done
# Fresh tables have no planner statistics yet; collect them so row estimates are realistic.
docker exec "$NAME" psql -U catalog -d sample_warehouse -c "ANALYZE" >/dev/null

export DATABASE_URL="postgresql+asyncpg://catalog:catalog@127.0.0.1:$PORT/catalog"
export INGESTION_SOURCES="sample-warehouse=postgresql://catalog:catalog@127.0.0.1:$PORT/sample_warehouse"
cd "$ROOT/backend"
"$PYTHON" -m alembic upgrade head
"$PYTHON" -m app.seed.export_fixture --out "$ROOT/frontend/src/demo/fixture.json"
