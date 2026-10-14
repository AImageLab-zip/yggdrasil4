"""OpenTelemetry for the API and its job worker (WP-101; architecture §7, "Observability").

With ``YGG_OTEL_ENDPOINT`` set, the API and ``ygg-worker`` export traces and metrics over
OTLP/HTTP (``yggdrasil_processor.telemetry.configure``). Three sources, each with an explicit,
reviewed set of attributes and nothing else (``tests/test_telemetry.py`` checks it):

- **HTTP** (:class:`TelemetryMiddleware`): a server span per request named by its method and
  route template (``GET /v1/projects/{project_id}``), with the operation ID and status code,
  and the ``http.server.request.duration`` histogram. Never the path (IDs, export link tokens),
  the query, headers or bodies. Callers' ``traceparent`` headers are ignored: every request
  starts its own trace, so a client cannot join or steer the server's traces.
- **Database** (:func:`instrument_engine`): a client span per statement with the SQL verb only
  (``SELECT``), never the statement or its parameters.
- **Jobs** (:func:`job_middleware`): a span per background job with its task name, queue and
  attempt, and the ``ygg.jobs.duration`` histogram by task and outcome. Never its arguments.

FastAPI's own telemetry is off (``create_app``): it records the URL path and query and logs
exception messages.
"""

import time
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi.routing import APIRoute
from fastapi.telemetry import TelemetryConfig
from opentelemetry import context as otel_context
from opentelemetry import metrics, trace
from opentelemetry.trace import SpanKind, StatusCode
from procrastinate.job_context import JobContext
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ygg_api import __version__
from ygg_api.settings import Settings
from yggdrasil_processor.telemetry import configure as configure_export
from yggdrasil_processor.telemetry import error_type, span

_SCOPE = "ygg_api"
tracer = trace.get_tracer(_SCOPE, __version__)
meter = metrics.get_meter(_SCOPE, __version__)

HTTP_DURATION = meter.create_histogram(
    "http.server.request.duration", unit="s", description="Duration of HTTP server requests."
)
JOB_DURATION = meter.create_histogram(
    "ygg.jobs.duration", unit="s", description="Duration of background jobs, by task and outcome."
)

# FastAPI(telemetry=…): its native spans carry `url.path` and `url.query`, and its log records
# exception messages; this module records what it needs instead.
FASTAPI_TELEMETRY_OFF: TelemetryConfig = {
    "tracing": False,
    "metrics": False,
    "logs": False,
    "operation_spans": False,
    "auto_configure": False,
}


def configure(settings: Settings, service: str) -> bool:
    """Export to ``settings.otel_endpoint`` as ``service`` (``ygg-api``, ``ygg-worker``)."""
    return configure_export(service=service, version=__version__, endpoint=settings.otel_endpoint)


def operation_name(route: object) -> str:
    """The route's operation ID as `app.operation_id` builds it, or `unmatched`."""
    if not isinstance(route, APIRoute):
        return "unmatched"
    return f"{route.tags[0]}_{route.name}" if route.tags else route.name


def _templates(app: Any) -> dict[str, str]:
    """Operation ID to path template (``/v1/projects/{project_id}``), from the OpenAPI
    document: routes included under a prefix keep their own path on the route object."""
    found: dict[str, str] = {}
    for path, operations in app.openapi().get("paths", {}).items():
        for operation in operations.values():
            if isinstance(operation, dict) and "operationId" in operation:
                found[operation["operationId"]] = path
    return found


class TelemetryMiddleware:
    """A server span and a duration per HTTP request, by route template (module docstring)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.templates: dict[str, str] | None = None

    def route(self, scope: Scope) -> str | None:
        """The matched route's template; None when no route matched."""
        route = scope.get("route")
        if not isinstance(route, APIRoute):
            path = getattr(route, "path", None)
            return path if isinstance(path, str) else None
        if self.templates is None:
            self.templates = _templates(scope["app"])
        return self.templates.get(operation_name(route), route.path)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        method: str = scope["method"]
        status: int | None = None

        async def send_status(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        started = time.perf_counter()
        # An empty context: a new trace whatever `traceparent` the caller sent.
        token = otel_context.attach(otel_context.Context())
        try:
            with tracer.start_as_current_span(
                method,
                kind=SpanKind.SERVER,
                attributes={"http.request.method": method},
                record_exception=False,
                set_status_on_exception=False,
            ) as current:
                failure: BaseException | None = None
                try:
                    await self.app(scope, receive, send_status)
                except BaseException as error:
                    failure = error
                    raise
                finally:
                    attributes: dict[str, str | int] = {"http.request.method": method}
                    if (route := self.route(scope)) is not None:
                        attributes["http.route"] = route
                        current.update_name(f"{method} {route}")
                    if status is not None:
                        attributes["http.response.status_code"] = status
                    if failure is not None or status is None or status >= 500:
                        attributes["error.type"] = (
                            error_type(failure) if failure is not None else str(status or 500)
                        )
                        current.set_status(StatusCode.ERROR)
                    current.set_attributes(attributes)
                    current.set_attribute("ygg.operation", operation_name(scope.get("route")))
                    HTTP_DURATION.record(time.perf_counter() - started, attributes)
        finally:
            otel_context.detach(token)


_SPAN_KEY = "_ygg_span"


def _verb(statement: str) -> str:
    words = statement.lstrip().split(None, 1)
    verb = words[0].upper() if words else ""
    return verb if verb.isalpha() and len(verb) <= 16 else "OTHER"


def instrument_engine(engine: AsyncEngine) -> None:
    """A client span per SQL statement on ``engine``: the verb only (module docstring)."""
    sync = engine.sync_engine

    def before(
        conn: Any, cursor: Any, statement: str, parameters: Any, context: Any, executemany: bool
    ) -> None:
        if context is None or not trace.get_current_span().is_recording():
            return
        verb = _verb(statement)
        current = tracer.start_span(
            f"db {verb}",
            kind=SpanKind.CLIENT,
            attributes={"db.system.name": "postgresql", "db.operation.name": verb},
        )
        setattr(context, _SPAN_KEY, current)

    def after(
        conn: Any, cursor: Any, statement: str, parameters: Any, context: Any, executemany: bool
    ) -> None:
        current = getattr(context, _SPAN_KEY, None)
        if current is not None:
            current.end()
            setattr(context, _SPAN_KEY, None)

    def failed(exception_context: Any) -> None:
        context = exception_context.execution_context
        current = getattr(context, _SPAN_KEY, None) if context is not None else None
        if current is not None:
            current.set_attribute("error.type", error_type(exception_context.original_exception))
            current.set_status(StatusCode.ERROR)
            current.end()
            setattr(context, _SPAN_KEY, None)

    event.listen(sync, "before_cursor_execute", before)
    event.listen(sync, "after_cursor_execute", after)
    event.listen(sync, "handle_error", failed)


async def job_middleware(
    call_next: Callable[[], Awaitable[Any]], context: JobContext, worker: Any
) -> Any:
    """Procrastinate worker middleware: a span and a duration per job (module docstring)."""
    job = context.job
    attributes: dict[str, str | int] = {"ygg.task": job.task_name, "ygg.queue": job.queue}
    started = time.perf_counter()
    outcome = "failed"
    token = otel_context.attach(otel_context.Context())
    try:
        with span(
            tracer,
            f"job {job.task_name}",
            kind=SpanKind.CONSUMER,
            attributes={**attributes, "ygg.attempt": job.attempts + 1},
        ):
            result = await call_next()
        outcome = "succeeded"
        return result
    finally:
        otel_context.detach(token)
        JOB_DURATION.record(time.perf_counter() - started, {**attributes, "ygg.outcome": outcome})
