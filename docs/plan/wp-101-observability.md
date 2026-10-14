# WP-101 · Observability

- **Status:** done
- **Phase:** 2 (item 16, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 16 and the owner's decisions there first)

## Goal

The API, worker and export worker emit OpenTelemetry traces and metrics.

## Scope

- OTel SDK in the services, an optional collector in compose, no patient data or ciphertext in spans.

## Acceptance

- A test that spans carry no request bodies; traces visible in a local collector.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Shared setup** `sdk/python-processor/src/yggdrasil_processor/telemetry.py`: `configure(service, version, endpoint)` installs the OpenTelemetry SDK's tracer and meter providers with OTLP/HTTP exporters (`{endpoint}/v1/traces`, `/v1/metrics`; resource `service.name`, `service.version`), once per process, and does nothing without an endpoint, with `OTEL_SDK_DISABLED=true` or without the SDK; `span(tracer, name, kind=, attributes=)` never records exception events or messages (only `error.type`, the class); `error_type()`. The SDK gained the `opentelemetry-api` dependency and an `otel` extra (`opentelemetry-sdk`, `opentelemetry-exporter-otlp-proto-http`), which the export worker's image installs and CI's per-Python SDK job tests.
- **API and job worker** `apps/api/src/ygg_api/telemetry.py`, on with `YGG_OTEL_ENDPOINT` (`settings.otel_endpoint`, an http(s) base URL without credentials, query or fragment): `TelemetryMiddleware` (a server span per request, named `METHOD /route/{template}`, attributes method, route template, status, `ygg.operation`, `error.type`; the template comes from the OpenAPI document by operation ID, because newer FastAPI keeps routes included under `/v1` with their own path; the histogram `http.server.request.duration`); `instrument_engine` (called by `db.create_engine`: a client span `db VERB` per statement inside a recording span, attributes `db.system.name`, `db.operation.name`); `job_middleware` (Procrastinate `worker_middleware` in `jobs._run_worker`: span `job <task>` with `ygg.task`, `ygg.queue`, `ygg.attempt`; histogram `ygg.jobs.duration` with `ygg.outcome`). `create_app` turns FastAPI's native telemetry off (`FASTAPI_TELEMETRY_OFF`). JSON log lines written inside a span carry `trace_id` (`logs.JsonFormatter`). `instance/metrics.py` takes `operation_name` from `telemetry`.
- **Export worker** (`export/worker.py`): span `export` (CONSUMER; `ygg.export.id`, `.destination`, `.outcome` ready/failed/stopped/abandoned, `.objects`, `.input_bytes`, `error.type`), children `export plan` (`ygg.export.parts`) and `export part` (`ygg.export.part`, `.part.bytes`); metrics `ygg.exports.duration`, `ygg.exports.input_bytes`. `ygg-export-worker run|bundled` call `configure` with `OTEL_EXPORTER_OTLP_ENDPOINT`.
- **Collectors**: `deploy/otel/collector.dev.yaml` and `compose.dev.yml` service `otel-collector` (profile `otel`, 127.0.0.1:4318, debug exporter, detailed); `deploy/otel/collector.yaml` and `compose.yml` service `otel-collector` (profile `otel`, hardened, image `otel/opentelemetry-collector:0.161.0` by digest, OTLP/HTTP receiver, Prometheus scrape of `api:8000/metrics` with the `metrics_token` file, `memory_limiter` and `batch`, debug exporter at basic verbosity; `YGG_OTEL_COLLECTOR_CONFIG` replaces the file). A new internal network `telemetry` joins the API, the worker, the export worker and the collector (which also has `egress` for a backend). `YGG_OTEL_ENDPOINT` is in `x-api-env` and becomes the export worker's `OTEL_EXPORTER_OTLP_ENDPOINT`; `.env.example` documents both variables.
- **Docs**: architecture §7 (the OpenTelemetry bullet, rewritten), the install guide's new "Observability" section, the SDK README (export worker telemetry), CLAUDE.md (the dev collector command, the telemetry invariant), later-phases item 16.

**Decisions** (no questions asked; the recommended option each time)

- **Own allowlisted instrumentation, no instrumentation libraries, FastAPI's native telemetry off.** FastAPI 0.142 ships native OpenTelemetry that records `url.path` (export link tokens, IDs) and `url.query` (search terms), logs exception messages, and auto-exports whenever `OTEL_EXPORTER_OTLP_ENDPOINT` is set; the contrib instrumentations record URLs and SQL statements. The allowlist is what the WP's "no patient data or ciphertext in spans" needs in a form tests can check.
- **No inbound trace context**: callers' `traceparent` is ignored; every request and job is a root.
- **`YGG_OTEL_ENDPOINT` for the API and worker** (a `YGG_*` setting, as every API setting), the standard `OTEL_EXPORTER_OTLP_ENDPOINT` for the export worker (a program institutions run on their own). No OTLP headers in the services (secrets are files): the collector sits on an internal network and holds any backend credentials itself.
- **Prometheus `/metrics` stays** (WP-37); the collector scrapes it, so its instance gauges reach OTLP backends too.
- **Processors (`ygg-processor run|serve`) are not instrumented**: they are operators' own programs; the WP names the API, the worker and the export worker.

**Verification** (this session)

- `make check`: lint, typecheck and every suite green after the allowlist fix (pytest 1939 passed, 8 skipped; Vitest web 609 passed, 1 skipped). The first run failed two telemetry tests because metric points are cumulative per process (the export worker's metrics reached the API test's allowlist); each test now checks its own metric families.
- `apps/api/tests/test_telemetry.py`: requests with a marker in a body, a query, a header, a validation failure, a project ID in the path, an export link token and a foreign `traceparent`: none of them in any exported span, attribute keys within the allowlist, no events, no status descriptions, server spans named by templates (`GET /v1/projects/{project_id}` with exactly method, route, status and operation), roots only, statements `db VERB` in the request's trace, the duration histogram by template; jobs: task, queue and attempt only, a failure records `RuntimeError` and not its message, durations by outcome; export off without an endpoint; the endpoint setting refuses non-URLs, credentials and queries. `test_export_worker.py::test_telemetry_names_counts_and_outcomes_only`: a ready and a failed export, no pseudonym, card title, plaintext, asset ID or error message in the spans, outcomes, counts and `ExportFailure` as the error class, metric attributes within their allowlist. `sdk/python-processor/tests/test_telemetry_spans.py`: `span` records the class only; `configure` is off without an endpoint and with `OTEL_SDK_DISABLED`.
- **Traces in a local collector**: the dev collector (`--profile otel`) with the API on :8190 (`YGG_OTEL_ENDPOINT=http://127.0.0.1:4318`) and `ygg-worker` showed `GET /v1/health/ready` with its `db SELECT` child, `GET /v1/projects/{project_id}` (401) and `GET /x/{token}` (404; neither the ID, the query nor the token appeared), `job auth.cleanup` with its `db DELETE` children (service `ygg-worker`), and the `http.server.request.duration` metric by template. `ygg-export-worker descriptor` still runs; the production collector configuration passes `otelcol validate`, and `docker compose -f deploy/compose.yml --profile otel config` resolves the service.
- `CI=1 make e2e`: 186 passed, 3 skipped (opt-in), 1 flaky (`formats.spec.ts`, the known host-load flake, passed on retry), 11.4 min. `pnpm --filter @yggdrasil/landing test`: 805 links checked, none broken.
- No new page, route, message or API operation: guides, catalogs, axe routes and authz gates are unchanged.

**Follow-ups**

- Storage (boto3 presigning is local; the export worker's and SDK's httpx calls) has no spans of its own; add client spans with host and status only if latency analysis needs them.
- The access log line is written outside the request's span, so it carries no `trace_id` (other lines inside a request do).
- No dashboard or alert rules ship; operators build them on the documented metric names.

**Gotchas**

- OpenTelemetry's global providers can be set once per process: tests use `apps/api/tests/otel_capture.py` (`capture()`), which installs in-memory providers on first use and records only inside its block.
- `scope["route"].path` lacks the `/v1` prefix in this FastAPI version; use the template from `TelemetryMiddleware.route`.
- New span or metric attributes must be added to the allowlists in `tests/test_telemetry.py` (`SPAN_KEYS`, `METRIC_KEYS`) or `test_export_worker.py` (`EXPORT_SPAN_KEYS`), after checking they carry only spec §4 metadata.
