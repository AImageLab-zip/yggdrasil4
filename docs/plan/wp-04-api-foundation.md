# WP-04 · API foundation

- **Status:** todo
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

_To be written by the session that executes this WP._
