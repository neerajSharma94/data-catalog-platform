# Data Catalog Platform

An internal data portal where teams register datasets, find them with faceted full-text search, follow lineage across the warehouse, see the blast radius of a change before making it, and build dashboards about the health of the data they own.

**[Live demo](https://neerajsharma94.github.io/data-catalog-platform/)**: try it in the browser, no sign-up or backend needed ([what it simulates](#live-demo)).

[![Live demo](https://img.shields.io/badge/live_demo-GitHub_Pages-2563eb)](https://neerajsharma94.github.io/data-catalog-platform/)
[![CI](https://github.com/neerajSharma94/data-catalog-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/neerajSharma94/data-catalog-platform/actions/workflows/ci.yml)
![Python 3.13](https://img.shields.io/badge/python-3.13-blue)
![Next.js](https://img.shields.io/badge/next.js-16-black)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

![Lineage explorer with impact analysis](docs/screenshots/lineage-impact.png)

<sub>Impact analysis on `sales.agg_daily_sales` (two hops): every downstream dataset, the teams to notify and the dashboards that would break.</sub>

## Contents

- [Live demo](#live-demo)
- [Features](#features)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Screenshots](#screenshots)
- [Design decisions](#design-decisions)
- [Testing](#testing)
- [Project layout](#project-layout)

## Live demo

**https://neerajsharma94.github.io/data-catalog-platform/** is a static build of the same Next.js frontend with the API replaced by a mock backend that runs in your browser. You're signed in as a data steward straight away. The banner at the top lets you switch between viewer, steward and admin, and reset the demo data.

**What the demo simulates.** The UI is the real app. The data is real too: `scripts/export-demo-fixture.sh` runs the actual seed script against a throwaway Postgres and exports it to JSON, so every dataset, edge, check run, dashboard, user and team matches what the full stack seeds. The backend is not real:

| In the full stack | In the demo |
| --- | --- |
| FastAPI + Postgres | A fetch-level adapter (`frontend/src/demo`) that answers the same routes with the same JSON shapes and status codes. Permission rules, field-level diffs and change summaries, `409` version conflicts (also across two tabs), quality-rule evaluation and the access workflow are ports of the Python logic. |
| OpenSearch | An in-memory index with the same fields, boosts, facets and highlighting. Scoring is BM25-like and fuzzy matching follows OpenSearch's `AUTO` rules, but rankings can differ slightly from the real engine. |
| Recursive CTEs for lineage | Breadth-first traversal with the same depth and node caps, giving the same impact report (affected datasets, teams to notify, dashboards). |
| arq worker | No background jobs. Saved-search alerts are evaluated when notifications are fetched. A Postgres scan replays a snapshot of a real scan of the sample warehouse. Manifests are parsed in the browser. Reindex is simulated. |
| JWT + rotating refresh cookies | No auth. The persona switcher picks the user. |
| Database | Your changes are kept in IndexedDB in your browser only. Nobody else sees them, and "Reset demo data" puts everything back. |

To run the demo build locally: `cd frontend && npm run build:demo && npm run serve:demo`, then open http://localhost:3102/data-catalog-platform/. The normal `npm run build` contains none of the demo code.

## Features

**Discovery**
- **Faceted full-text search** on OpenSearch: typo tolerance (`custmer` finds customers), highlighted matches in titles, descriptions and column names, "did you mean" suggestions, disjunctive facets (certification, PII, domain, owner team, dataset type, quality status, tags), sorting and pagination. Search state is kept in the URL, so you can share a link to a result set.
- **Search-as-you-type suggestions** in the header and a **⌘K command palette** for datasets, pages and actions.
- **Saved searches with alerts.** Save a query, turn on alerts, and the worker tells you when new datasets match it.

**Dataset registry**
- Datasets with schema, owners, tags, certification, PII classification per column, freshness SLA and a Markdown description.
- **Versioned change history** with a field-level diff for every edit ("Changed title and 1 column"), plus **optimistic concurrency**: two stewards editing at once get a `409`, not a silent overwrite.
- Row-count and freshness-lag charts, with the SLA drawn as a reference line.

**Lineage**
- Lineage edges live in Postgres and are walked with **recursive CTEs** (depth and node caps, cycle-safe).
- An interactive **React Flow graph** laid out with dagre: expand or collapse any node upstream or downstream (fetched on demand), choose the depth, open fullscreen.
- **Column-level lineage**: click an edge to see which columns feed which.
- **Impact analysis** for a whole dataset or a single column. It shows the affected datasets grouped by owning team and any dashboards that read them.

**Operations**
- **Ingestion jobs**: scan a registered Postgres source (tables, columns, row counts, foreign keys become lineage) or upload a JSON/CSV manifest. Jobs run on the worker, and the UI shows live progress, logs and retry.
- **Data quality checks**: freshness, minimum row count, row-count change, null rate and schema drift. They run every 15 minutes, keep a run history per check and roll up into a catalogue-wide quality page.
- **Access requests**: viewers request access with a justification. Stewards of the owning team approve or deny (a denial needs a reason), and grants appear on the dataset. Every decision is written to the audit log.
- **Admin**: users, roles and teams, a zero-downtime search reindex with job history and outbox health, and a filterable audit log.

**Dashboards**
- Drag-and-resize grid (react-grid-layout) with **chart** (row count, freshness, column count across several datasets), **stat**, **link** and **Markdown note** tiles.
- **Personal layouts**: rearranging a shared dashboard saves your own layout without changing anyone else's, and you can reset to the owner's layout.

**Platform**
- JWT access tokens plus rotating refresh tokens. Three roles (**viewer**, **data steward**, **admin**) enforced on the server, and team-scoped steward permissions.
- Dark mode, keyboard-friendly UI, responsive down to mobile.
- A seed script that builds a believable fictional company: 8 teams, 15 users, 151 datasets across 8 domains, 178 lineage edges, 304 quality checks with 30 days of history, dashboards, access requests and saved searches.

## Architecture

```mermaid
flowchart LR
    subgraph Browser
        UI["Next.js 16 app<br/>React 19 · TanStack Query<br/>React Flow · recharts"]
    end

    subgraph web["web (Next.js server)"]
        RW["/api/* rewrite"]
    end

    subgraph api["api (FastAPI)"]
        R["Routers<br/>auth · datasets · search · lineage<br/>dashboards · ingestion · quality · access · admin"]
        S["Services<br/>SQLAlchemy 2 async"]
    end

    subgraph worker["worker (arq)"]
        W1["index_outbox<br/>every write + every 15s"]
        W2["run_ingestion"]
        W3["reindex<br/>alias swap"]
        W4["quality checks<br/>every 15 min"]
        W5["saved-search alerts<br/>every 5 min"]
    end

    PG[("PostgreSQL 18<br/>catalog + outbox<br/>recursive CTE lineage")]
    OS[("OpenSearch 3<br/>datasets alias")]
    RD[("Redis 8<br/>job queue · rate limits")]
    SRC[("Registered sources<br/>e.g. sample_warehouse")]

    UI --> RW --> R --> S
    S -- "rows + outbox in one transaction" --> PG
    S -- "search queries" --> OS
    S -- "enqueue jobs" --> RD
    RD --> worker
    W1 -- "SELECT ... FOR UPDATE SKIP LOCKED" --> PG
    W1 -- "bulk index" --> OS
    W3 --> OS
    W2 -- "read-only scan" --> SRC
    W2 --> PG
    W4 --> PG
    W5 --> OS
```

| Layer | Stack |
| --- | --- |
| API | Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 (async, asyncpg), Alembic |
| Search | OpenSearch 3 with custom analyzers, `function_score` ranking, `search_as_you_type` |
| Background work | arq on Redis, with cron jobs for the outbox, quality and alerts |
| Web | Next.js 16 (App Router, standalone output), React 19, strict TypeScript, Tailwind CSS 4, TanStack Query, React Flow + dagre, react-grid-layout, recharts, cmdk, Radix |
| Tooling | uv, ruff, mypy, pytest, ESLint, Prettier, Vitest + Testing Library + MSW, Playwright |
| Delivery | Docker Compose (memory-capped services), GitHub Actions |

## Quick start

Requirements: Docker with Compose v2 and roughly 3 GB of free memory.

```bash
git clone https://github.com/neerajSharma94/data-catalog-platform.git
cd data-catalog-platform
cp .env.example .env            # optional: defaults work for local use
docker compose up --build -d    # postgres, opensearch, redis, api, worker, web
docker compose exec api python -m app.seed --reset
```

Then open:

| | URL |
| --- | --- |
| Web app | http://localhost:3100 |
| API docs (OpenAPI / Swagger) | http://localhost:8100/api/docs |
| API docs through the web app | http://localhost:3100/api/docs |

**Demo accounts.** All of them are fictional, and every one uses the password `catalog-demo`:

| Email | Role | What to try |
| --- | --- | --- |
| `admin@example.com` | Admin | Users and roles, reindex, audit log |
| `steward@example.com` | Data steward (Commerce Analytics) | Edit and certify datasets, approve access requests, run quality checks, scan the sample warehouse |
| `viewer@example.com` | Viewer (Product Analytics) | Search, request access, build a personal dashboard layout |

The compose file maps host ports **3100** (web), **8100** (api), **5433** (Postgres), **9201** (OpenSearch) and **6380** (Redis) so the stack can run next to other local services. Stop it with `docker compose down`; add `-v` to drop the data volumes.

<details>
<summary>Running without Docker for development</summary>

```bash
# infrastructure only
docker compose up -d postgres opensearch redis

# backend
cd backend
uv sync
uv run alembic upgrade head
uv run python -m app.seed --reset
uv run uvicorn app.main:app --reload --port 8100
uv run arq app.worker.main.WorkerSettings     # in a second terminal

# frontend
cd frontend
npm install
API_INTERNAL_URL=http://localhost:8100 npm run dev   # http://localhost:3100
```
</details>

## Screenshots

| | |
| --- | --- |
| ![Home](docs/screenshots/home.png) **Home**: catalogue health at a glance | ![Search](docs/screenshots/search.png) **Search**: a typo-tolerant query with highlights and facets |
| ![Dataset overview](docs/screenshots/dataset-overview.png) **Dataset overview**: volume and freshness against the SLA | ![Schema](docs/screenshots/dataset-schema.png) **Schema**: PII classification and inline steward edits |
| ![Dataset history](docs/screenshots/dataset-history.png) **History**: field-level diffs for every version | ![Dataset quality](docs/screenshots/dataset-quality.png) **Quality checks** with run history |
| ![Dashboard](docs/screenshots/dashboard.png) **Dashboards**: drag-and-resize tiles, personal layouts | ![Ingestion](docs/screenshots/ingestion.png) **Ingestion** jobs with progress and logs |
| ![Access requests](docs/screenshots/access-requests.png) **Access requests** inbox | ![Data quality](docs/screenshots/quality.png) **Data quality** across the catalogue |
| ![Command palette](docs/screenshots/command-palette.png) **⌘K command palette** | ![Admin](docs/screenshots/admin.png) **Admin**: roles, reindex, audit log |
| ![Dark mode](docs/screenshots/dark-dataset.png) **Dark mode** | <img src="docs/screenshots/mobile-dataset.png" alt="Mobile dataset page" width="200"> **Mobile** |

## Design decisions

**The search index never drifts from the database (transactional outbox).**
Every write that changes searchable data also inserts a `search_outbox` row in the *same transaction*. After commit, the API enqueues an `index_outbox` job. The worker claims rows with `SELECT ... FOR UPDATE SKIP LOCKED`, re-reads the current state of each dataset, bulk-indexes it and deletes the rows. A cron job drains the outbox every 15 seconds as a safety net. If OpenSearch is down, writes still succeed and the index catches up later. Concurrent workers never index the same row twice, and because indexing always reads the latest state, replaying is idempotent. The admin page shows the outbox backlog and errors.

**Zero-downtime reindex.** The app only ever talks to an alias. A reindex builds a new timestamped physical index from Postgres, then atomically swaps the alias and deletes the old index, so search keeps working throughout. Reindexes run as tracked jobs.

**Search relevance is deliberate.**
- Facets are *disjunctive*: filters go in `post_filter`, and each facet aggregation applies every filter except its own. Ticking "Sales" therefore still shows the counts for the other domains.
- Ranking uses `function_score` on top of BM25: certified datasets are boosted, datasets with failing quality are demoted, and widely used datasets (many downstream consumers, `log2p`) rank higher.
- Identifiers such as `fct_orders` are tokenized on `_` and `.`, so "orders" matches `sales.fct_orders`.
- Fuzzy matching (`fuzziness: AUTO`) runs alongside exact matching, which drives "did you mean".
- Markdown is stripped before indexing so snippets read as prose, and highlights are HTML-encoded before the `<mark>` tags are added. The UI never renders raw user HTML.

**Lineage in Postgres, not a graph database.**
- Edges are a plain table, and traversal is a recursive CTE that carries a path array to stop cycles, with a maximum depth (10) and a node cap (400) so one query can't fan out across the whole warehouse.
- Column-level mappings hang off each edge. Impact analysis runs the downstream walk, optionally starting from one column, then groups results by owning team and joins dashboard tiles that read affected datasets.
- For a catalogue this size a graph database would be one more system to run with little gain.
- The UI loads one hop at a time and merges subgraphs on the client. Expand and collapse work on that merged graph, and dagre re-lays it out.

**Auth that would pass a security review.**
- Access tokens are short-lived JWTs (15 min) kept only in memory in the browser.
- Refresh tokens are opaque random strings, stored as SHA-256 hashes and rotated on every use. They travel in an `httpOnly`, `SameSite=Lax` cookie scoped to `/api/auth`. Because the browser reaches the API through the Next.js origin (`/api/*` rewrite), the cookie is first-party and CORS isn't needed.
- Presenting an already-rotated token is treated as theft and revokes the whole token family.
- The client deduplicates concurrent refreshes (single-flight), so a burst of 401s triggers one refresh, not ten.
- Login is rate-limited per email and IP in Redis.

**Authorization lives on the server and is scoped.**
- Roles are checked in FastAPI dependencies.
- Stewards can edit, certify and approve access only for datasets their own team owns. Admins can act on anything.
- Separation of duties: nobody can approve their own access request.
- The UI hides what you can't do, but the API is the source of truth, and integration tests cover the negative paths.

**Versioned, conflict-safe edits.** Every update stores a field-level diff (including per-column changes) as a new version and summarises it in plain English. Clients send `expected_version`, and a stale write returns `409 Conflict` instead of last-write-wins.

**Ingestion can't be used for SSRF.** Users can't type a connection string. Ingestion targets a *named* source that an operator configures through environment variables (`INGESTION_SOURCES`). Scans are read-only and record progress in the database so the UI can poll them. Manifests are validated with Pydantic before anything is written.

**Dashboards: one shared definition, many personal layouts.** A tile's config is a Pydantic discriminated union (`chart | stat | link | markdown`) validated on write. The owner's layout is the default. When anyone else drags a tile, their own layout row is saved, which leaves the shared dashboard untouched.

**Charts follow a written set of rules.** Series colours come in a fixed categorical order and stay with their entity. There are no dual axes. A legend appears only when there are two or more series. Every chart can switch to a table view. Status colours always come with an icon and a label, never colour alone.

**Frontend correctness.** The project uses strict TypeScript, ESLint with React Hooks v7 rules (no `setState` in effects, so derived state, `useSyncExternalStore` and keyed remounts are used instead), TanStack Query keys from a single factory, and URL state for search and tabs, so the back button and shared links behave as expected.

## Performance

These numbers were measured on a single developer laptop (Apple M5, 16 GB RAM) against the Docker Compose stack with the seeded catalogue. They are a sanity check, not a benchmark:

| Operation | Measured |
| --- | --- |
| Seed from scratch (`app.seed --reset`: 151 datasets, 178 edges, 304 checks with history, indexed) | about 4 s |
| `GET /api/search`: 100 requests over 10 queries | p50 16 ms, p95 37 ms end to end (OpenSearch `took`: p50 10 ms, p95 27 ms) |
| `GET /datasets/{id}/lineage` at depth 3 in both directions (38 nodes, 43 edges) | p50 12 ms, p95 16 ms over 50 requests |
| `GET /datasets/{id}/impact` (29 downstream datasets) | p50 7 ms, p95 11 ms over 30 requests |

## Testing

| Suite | What it covers | Count |
| --- | --- | --- |
| Backend unit (`backend/tests/unit`) | Search query building, highlighting and Markdown stripping, permission rules, token handling, diffing and change summaries, freshness and quality-rule evaluation, manifest parsing | 64 |
| Backend integration (`backend/tests/integration`) | Real Postgres, OpenSearch and Redis: migrations, auth (refresh rotation and reuse detection, rate limits), dataset CRUD with versioning and 409s, outbox → index sync, reindex, recursive lineage and impact, Postgres-scan ingestion, the access workflow and audit log, dashboards, quality runs, alerts | 41 |
| Frontend component (`frontend/src/**/*.test.tsx`) | Vitest + Testing Library + MSW: API client (including single-flight refresh), search box suggestions, facets, highlight rendering, charts and their table view, lineage graph merge and visibility logic | 26 |
| Demo backend (`frontend/src/demo/*.test.ts`) | The in-browser mock API seeded from the fixture: auto sign-in, typo-tolerant search and suggestions, impact analysis, versioned edits with `409`s, role checks | 6 |
| Demo smoke (`frontend/e2e-demo`) | Playwright against the static export served under the Pages base path: search, dataset page, lineage + impact, edit + history, two-tab conflict, dashboards, quality, access requests, palette, persona switcher and reset, deep-link reloads | 5 |
| End to end (`frontend/e2e`) | Playwright against the full Docker stack: typo search → facet → dataset → lineage → impact; ⌘K palette; a steward registers and edits a dataset; viewer requests access and the steward approves; role guards; a dashboard is built and persists; a warehouse scan runs to success | 6 |

```bash
# backend (needs the compose infrastructure running)
cd backend && uv run ruff check . && uv run mypy app && uv run pytest

# frontend
cd frontend && npm run lint && npm run typecheck && npm test

# end to end (needs the full stack running and seeded)
cd frontend && npx playwright test

# static demo smoke test
cd frontend && npm run build:demo && npm run e2e:demo
```

CI (`.github/workflows/ci.yml`) runs four jobs on every push:
1. **Backend**: ruff lint and format check, mypy, then pytest against Postgres, OpenSearch and Redis service containers.
2. **Frontend**: ESLint, Prettier, `tsc`, Vitest and `next build`.
3. **Demo**: builds the static GitHub Pages export and runs the demo smoke test against it.
4. **End to end**: builds both Docker images, starts the whole stack, seeds it, runs Playwright and uploads the report.

`.github/workflows/pages.yml` builds the demo, smoke-tests it and deploys it to GitHub Pages on every push to `main`.

## Project layout

```
backend/
  app/
    api/          FastAPI routers (one per area)
    core/         config, database, security, errors, dependencies
    models/       SQLAlchemy models
    schemas/      Pydantic request and response models
    services/     domain logic: datasets, search, lineage, ingestion, quality, alerts
    worker/       arq tasks and cron schedule
    seed/         fictional demo catalogue
  alembic/        migrations
  tests/          unit + integration
frontend/
  src/app/        Next.js routes (App Router)
  src/components/ UI by feature: search, lineage, datasets, dashboards, charts, shell, ui
  src/lib/        API client, query hooks, types, formatting
  src/demo/       in-browser mock backend and fixture for the GitHub Pages demo
  e2e/            Playwright journeys
  e2e-demo/       smoke test for the static demo
infra/postgres/   init SQL for the sample warehouse used by ingestion
scripts/          export-demo-fixture.sh: regenerates the demo fixture from the real seed
```

## License

[MIT](LICENSE) © 2026 Neeraj Sharma
