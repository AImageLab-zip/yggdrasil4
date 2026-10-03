# WP-04 · API foundation

- **Status:** done
- **Phase:** 0 — Foundations
- **Depends on:** WP-00
- **Spec:** §3, §4, §13 (instance health), §15 (API stack); `docs/architecture.md` §7, §8, §9, §13

## Goal

A production-shaped FastAPI skeleton with database, migrations, object storage and background-job plumbing, plus the test harness every backend WP reuses.

## Scope

- **Settings** (pydantic-settings): defaults match `deploy/dev.env`, and `.env` or the environment can override them. The file documents every setting.
- **App factory:**
  - routers under `/v1`;
  - RFC 9457 problem+json handlers for HTTP errors, validation errors and unexpected errors (no stack traces leaked);
  - request-ID middleware and structured JSON logging (stdlib `logging`);
  - CORS only for configured development origins.
- **Database:**
  - SQLAlchemy 2 async with psycopg 3 (`postgresql+psycopg`) and a session dependency;
  - declarative base with UUIDv7 primary keys (`uuid.uuid7()`), timestamps and naming conventions for constraints.
- **Alembic:**
  - an async env;
  - a first migration that installs the Procrastinate schema, excluded from autogenerate;
  - `make migrate`.
  - **CI checks:**
    - exactly one head;
    - `alembic upgrade head` and `alembic check` against a fresh database;
    - no migration file that exists on `origin/main` is modified.
- **Procrastinate:**
  - an app on the same psycopg connection pool;
  - a worker entry point (`ygg-worker`, `make worker`);
  - a test proving that a job enqueued in a transaction that is rolled back never runs.
- **Storage module:**
  - an internal S3 client (HEAD, DELETE, ListParts, CORS, lifecycle);
  - a presigner bound to the public endpoint setting;
  - path-style addressing, region from settings, botocore `request_checksum_calculation="when_required"`.
  - Blocking calls are kept off the event loop.
- **`ygg-admin` CLI** (argparse):
  - `migrate`;
  - `storage-bootstrap`: sets the bucket CORS from the allowed-origins setting and adds the lifecycle rule that aborts incomplete multipart uploads after one day.
  - CORS allows GET, PUT and HEAD with the `Range` and `Content-Type` headers, and exposes `Content-Range`, `Content-Length` and `ETag`.
- **Health:** `GET /v1/health` (liveness) and `GET /v1/health/ready` (database and storage).
- **Test harness** (pytest fixtures):
  - create a fresh test database per session on the compose Postgres and migrate it;
  - isolate each test (transaction rollback or truncation);
  - an async HTTP client (httpx2 ASGI transport);
  - a unique S3 key prefix per test, cleaned up afterwards.
- **OpenAPI → TS:**
  - `make gen` exports the OpenAPI document and runs openapi-typescript into `apps/web/src/api/schema.d.ts`;
  - a CI drift check.
  - Pin openapi-typescript and check whether it needs `typescript@6` locally.

## Out of scope

Domain tables and routes (auth WP-05, projects WP-09, …).

## Design notes

- The API never proxies object bytes.
- Error `type` values are stable URNs (`urn:ygg:problem:<slug>`), with `title`, `status`, `detail`, and `errors[]` for validation failures.
- Keep one module per concern (`db`, `storage`, `jobs`, `errors`, `settings`). Later WPs add domain packages next to them.

## Acceptance

- `make dev-up && make check` pass. Tests cover:
  - the problem+json shape for 404, 422 and 500;
  - readiness reporting both database and storage;
  - a presigned PUT then GET round trip against Garage, including a CORS preflight from an allowed origin and a Range GET (206);
  - the Procrastinate rollback test.
- The CI `api` workflow runs the Alembic checks; the `make gen` drift check runs in CI.

## Handoff notes

**What exists** (`apps/api/src/ygg_api/`, one module per concern)

- **`settings.py`:** `Settings` (pydantic-settings, prefix `YGG_`, each field documented) and the cached `get_settings()`. Sources, later wins: `deploy/dev.env`, `.env` (both relative to the working directory, skipped when missing), then the environment. Non-secret defaults target the compose services; `YGG_S3_ACCESS_KEY_ID` and `YGG_S3_SECRET_ACCESS_KEY` have no default and come from `deploy/dev.env` in development. `web_origins` feeds the bucket CORS rules; `api_cors_origins` (empty by default) is the only thing that turns on API CORS.
- **`app.py`:** `create_app(settings=None)`. The lifespan opens the pool, binds Procrastinate to it, and puts `sessionmaker` and `storage` on `app.state`. Routers mount under one `/v1` router whose `responses` document `4XX`/`5XX` as `application/problem+json` (this also suppresses FastAPI's default 422 schema). Operation IDs are `<first tag>_<function name>` (`health_ready`). A custom `openapi()` adds the `Problem` and `InvalidParam` components.
- **`errors.py`:** handlers for `ProblemError` (raise it with a status and slug), Starlette `HTTPException` (slug = status phrase: `not-found`, `method-not-allowed`), `RequestValidationError` (slug `validation`, `errors[]` of `{pointer, detail, code}` with pointers like `/body/title`, `/query/limit`) and any other exception (slug `internal`, generic detail, logged with the request ID, `X-Request-ID` header kept). `detail` and `errors` are omitted, never `null`.
- **`logs.py`:** `JsonFormatter` (one JSON object per line, `extra=` fields included), `configure_logging(level)` (routes uvicorn and Procrastinate through it and disables uvicorn's access log), and `RequestIdMiddleware` (keeps a well-formed caller `X-Request-ID`, else a UUIDv7; sets `request.state.request_id`, a context var for log records, and writes the `ygg_api.access` log line with status and duration).
- **`db.py`:** one `psycopg_pool.AsyncConnectionPool` (`close_returns=True`) shared by SQLAlchemy (`NullPool` + `async_creator=pool.getconn`) and Procrastinate. `Base` (naming conventions), `IdMixin` (UUIDv7 `id`), `TimestampMixin` (`created_at`, `updated_at`), the `Session` dependency (commit explicitly; the rest rolls back), `driver_connection(session)`.
- **`jobs.py`:** the Procrastinate `app` (declare tasks with `@jobs.app.task(name=…)`), `open_jobs(pool)`, `defer(session, task, **kwargs)` (enqueues on the session's connection, inside its transaction) and the `ygg-worker` entry point (graceful on SIGTERM).
- **`storage.py`:** `Storage.from_settings()`: an internal client (`head`, `delete`, `list_parts`, `ping`, `bootstrap`) and a presigner on `presign_endpoint_url` (`presign_get`, `presign_put`). Path-style, region from settings, `when_required` checksums, network calls in `asyncio.to_thread`.
- **`health.py`:** `GET /v1/health` (liveness, version) and `GET /v1/health/ready` (`{status, database, storage}`, 503 naming what failed, 3 s per check).
- **`admin.py`:** `ygg-admin migrate` and `ygg-admin storage-bootstrap` (argparse).
- **`migrations/`:** async `env.py` (autogenerate ignores `procrastinate_*` tables), `script.py.mako`, `0001_procrastinate.py`, which runs a frozen copy of Procrastinate 3.10.0's `schema.sql` (`migrations/sql/`, MIT notice kept) and whose downgrade drops what it created. `migrations.config(url)` and `migrations.upgrade(url)`. Root `pyproject.toml` has `[tool.alembic]`, so `uv run alembic …` works from the repository root; new revisions are ruff-fixed and formatted by post-write hooks.
- **`openapi.py`:** `python -m ygg_api.openapi <path>`, used by `make gen`.
- **Tests (`apps/api/tests/`):** `conftest.py` creates `ygg_test_<random>` on the compose Postgres, migrates it, and drops it after the session (`settings` fixture). After each test every table except `KEEP_TABLES` is truncated. Fixtures: `app` (session, lifespan running), `client` (httpx2 ASGI transport, unhandled errors → 500), `storage`, `s3_prefix` (cleaned up). pytest-asyncio runs every test and fixture on one session loop (`asyncio_mode = "auto"`).
- **TS client types:** `apps/api/package.json` (`@yggdrasil/api`) runs the export and openapi-typescript 7.13 into `apps/web/src/api/schema.d.ts`; `apps/api/openapi.json` is committed too. Both are excluded from Biome.

**Commands:** `make migrate`, `make worker`; `make dev-up` now also runs `ygg-admin storage-bootstrap` and `ygg-admin migrate` (so it needs `make setup` first); `make gen` also regenerates the OpenAPI document and client types.

**CI:** the `api` workflow fails a PR that modifies or deletes files under `migrations/versions` or `migrations/sql` that exist on the base branch; pytest checks for one head and runs `alembic check` on the freshly migrated test database. The `web` workflow installs uv and runs on `apps/api/**` changes too, so the `make gen` drift check covers the API (the WP-01 follow-up).

**Deviations**

- **openapi-typescript and TypeScript.** It needs the TypeScript compiler API, which TypeScript 7 does not ship (its package exports only the version). pnpm resolves peer dependencies before `overrides` and `packageExtensions`, so the generator lives in its own workspace package (`apps/api/package.json`) with `typescript@5.9.3` (its declared peer range is `^5.x`). `docs/architecture.md` §2 says so.
- **`deploy/dev.env`** variables are now `YGG_S3_*` and `YGG_SMTP_*`, so the API reads the file as settings; `deploy/garage/init.sh` follows.
- **openapi-fetch** is not added yet: nothing calls the API from the web app until WP-07.

**Follow-ups**

- **WP-05:** add SMTP settings named after the existing `YGG_SMTP_HOST` and `YGG_SMTP_PORT`. Put the `Origin` check for unsafe methods next to the request-ID middleware; `web_origins` is the allowed list. Import each module that declares tables in `migrations/env.py` (see the comment there) and generate migration `0002` with `--rev-id 0002`.
- **WP-07:** openapi-fetch only infers bodies for `${string}/json` media types, so error bodies (`application/problem+json`) need `components["schemas"]["Problem"]` explicitly.
- **WP-11:** multipart presigning (`upload_part`) and completion belong in `Storage` next to `list_parts`.
- **WP-32 (instance health):** queue depth (`procrastinate_jobs`), pending migrations (`ScriptDirectory` heads vs `alembic_version`) and version are not exposed yet.
- **Upgrading Procrastinate:** apply its new `procrastinate/sql/migrations/*.sql` files in a new Alembic revision; never touch `0001` or its SQL file.

**Gotchas**

- **Garage CORS:** `AllowedHeaders` match case-sensitively and browsers send lowercased names, so the rule lists `range` and `content-type`. A preflight from an unknown origin gets 403 (with a stray `Access-Control-Allow-Origin: *`), which browsers treat as failure.
- **Starlette's outermost error middleware** answers unhandled exceptions after the request-ID middleware returned, so the 500 handler reads the ID from `request.state`.
- **Test isolation is truncation, not rollback,** so code under test may commit and jobs may be run by a worker (`jobs.app.run_worker_async(wait=False, install_signal_handlers=False, listen_notify=False)`). Tables that migrations fill must go in `KEEP_TABLES`.
- **Procrastinate tasks** register on the module-level app when their module is imported. `ygg-worker` imports only `ygg_api.jobs`, so list task modules in `procrastinate.App(import_paths=[…])` there.
- **`Settings()`** fails without S3 credentials; `ygg_api.openapi` passes placeholders.
- **mypy** runs the `pydantic.mypy` plugin (needed for positional `Field` defaults).
- **Pytest configuration is per package for the SDK.** The `sdk` matrix runs `pytest sdk/python-processor/tests` without the workspace's plugins, so `sdk/python-processor/pyproject.toml` has its own `[tool.pytest.ini_options]`; the root one (with the pytest-asyncio options) would fail `--strict-config` there.
