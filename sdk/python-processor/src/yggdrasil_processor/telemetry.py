"""OpenTelemetry traces and metrics for Yggdrasil's services (WP-101).

One setup for the API, its job worker and the export worker: :func:`configure` installs the
OpenTelemetry SDK's tracer and meter providers, exporting over OTLP/HTTP to a collector, when an
endpoint is given and the SDK is installed (the ``otel`` extra); otherwise every tracer and meter
stays OpenTelemetry's no-op and costs nothing.

**What telemetry may carry.** Spans and metrics name operations and count, time and size them:
route templates, operation IDs, task names, status codes, error classes, object counts and
byte totals. They never carry a request or response body, a query string, a header, a path with
IDs or tokens, a task's arguments, an exception's message or stack trace, decrypted content or
ciphertext. Code adds attributes explicitly through :func:`span`, which neither records
exceptions nor sets their message as the status description, since a message can quote data.
"""

from __future__ import annotations

import contextlib
import logging
import os
from collections.abc import Iterator, Mapping
from typing import TypeAlias

from opentelemetry import metrics, trace
from opentelemetry.trace import Span, SpanKind, StatusCode

log = logging.getLogger(__name__)

AttributeValue: TypeAlias = "str | bool | int | float"

_configured: list[str] = []


def error_type(error: BaseException) -> str:
    """The exception's class (``httpx2.ConnectError``): never its message."""
    cls = type(error)
    return (
        cls.__qualname__ if cls.__module__ == "builtins" else f"{cls.__module__}.{cls.__qualname__}"
    )


@contextlib.contextmanager
def span(
    tracer: trace.Tracer,
    name: str,
    *,
    kind: SpanKind = SpanKind.INTERNAL,
    attributes: Mapping[str, AttributeValue] | None = None,
) -> Iterator[Span]:
    """A span around the block, current inside it. An exception marks it failed with
    ``error.type`` (the class) only: no exception event, message or stack trace."""
    with tracer.start_as_current_span(
        name,
        kind=kind,
        attributes=dict(attributes or {}),
        record_exception=False,
        set_status_on_exception=False,
    ) as current:
        try:
            yield current
        except BaseException as error:
            current.set_attribute("error.type", error_type(error))
            current.set_status(StatusCode.ERROR)
            raise


def configure(*, service: str, version: str, endpoint: str | None) -> bool:
    """Export traces and metrics to the OTLP/HTTP collector at ``endpoint`` (its base URL, such
    as ``http://otel-collector:4318``) as ``service``.

    Returns whether export is on: not without an endpoint, with ``OTEL_SDK_DISABLED=true``, or
    without the SDK. Once per process; later calls change nothing. The SDK reads the standard
    ``OTEL_*`` variables for what this leaves open (sampler, export intervals, resource
    attributes). The service name and version are this program's; nothing else describes the
    host.
    """
    if not endpoint or os.environ.get("OTEL_SDK_DISABLED", "").strip().lower() == "true":
        return False
    if _configured:
        return True
    try:
        from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
        from opentelemetry.sdk.metrics import MeterProvider
        from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor
    except ImportError:
        log.warning(
            "OpenTelemetry export needs the SDK (yggdrasil-processor[otel]); telemetry is off"
        )
        return False
    base = endpoint.rstrip("/")
    resource = Resource.create({"service.name": service, "service.version": version})
    tracer_provider = TracerProvider(resource=resource)
    tracer_provider.add_span_processor(
        BatchSpanProcessor(OTLPSpanExporter(endpoint=f"{base}/v1/traces"))
    )
    trace.set_tracer_provider(tracer_provider)
    reader = PeriodicExportingMetricReader(OTLPMetricExporter(endpoint=f"{base}/v1/metrics"))
    metrics.set_meter_provider(MeterProvider(resource=resource, metric_readers=[reader]))
    _configured.append(service)
    log.info("OpenTelemetry export to %s as %s", base, service)
    return True
