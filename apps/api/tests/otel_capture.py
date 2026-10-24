"""Captures OpenTelemetry spans and metrics in-process for the telemetry tests.

The SDK's global providers can be set once per process: :func:`capture` installs them on first
use, and records only inside its block, so the rest of the suite runs as without telemetry.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

from opentelemetry import metrics, trace
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader
from opentelemetry.sdk.trace import ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExporter, SpanExportResult


class _Collector(SpanExporter):
    def __init__(self) -> None:
        self.on = False
        self.spans: list[ReadableSpan] = []

    def export(self, spans: Any) -> SpanExportResult:
        if self.on:
            self.spans.extend(spans)
        return SpanExportResult.SUCCESS


@dataclass
class Captured:
    spans: list[ReadableSpan] = field(default_factory=list)
    points: list[tuple[str, dict[str, Any]]] = field(default_factory=list)
    """(metric name, data point attributes) of every point recorded so far (cumulative)."""

    def dump(self) -> str:
        """Everything the spans would export, as one string to search."""
        return "\n".join(span.to_json() for span in self.spans)

    def named(self, name: str) -> list[ReadableSpan]:
        return [span for span in self.spans if span.name == name]


_state: dict[str, Any] = {}


def _install() -> tuple[_Collector, InMemoryMetricReader]:
    if not _state:
        collector = _Collector()
        provider = TracerProvider()
        provider.add_span_processor(SimpleSpanProcessor(collector))
        trace.set_tracer_provider(provider)
        reader = InMemoryMetricReader()
        metrics.set_meter_provider(MeterProvider(metric_readers=[reader]))
        _state.update(collector=collector, reader=reader)
    return _state["collector"], _state["reader"]


def _points(reader: InMemoryMetricReader) -> list[tuple[str, dict[str, Any]]]:
    data = reader.get_metrics_data()
    found = []
    for resource in data.resource_metrics if data else []:
        for scope in resource.scope_metrics:
            for metric in scope.metrics:
                for point in metric.data.data_points:
                    found.append((metric.name, dict(point.attributes or {})))
    return found


@contextmanager
def capture() -> Iterator[Captured]:
    collector, reader = _install()
    collector.spans = []
    collector.on = True
    result = Captured()
    try:
        yield result
    finally:
        collector.on = False
        result.spans = list(collector.spans)
        collector.spans = []
        result.points = _points(reader)
