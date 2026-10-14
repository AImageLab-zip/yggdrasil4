"""The telemetry helpers (WP-101): spans record an error's class, never its message."""

from __future__ import annotations

import pytest

from yggdrasil_processor import telemetry

trace_sdk = pytest.importorskip("opentelemetry.sdk.trace")
export = pytest.importorskip("opentelemetry.sdk.trace.export.in_memory_span_exporter")


def test_span_records_the_error_class_only() -> None:
    exporter = export.InMemorySpanExporter()
    provider = trace_sdk.TracerProvider()
    provider.add_span_processor(trace_sdk.export.SimpleSpanProcessor(exporter))
    tracer = provider.get_tracer("test")
    with telemetry.span(tracer, "ok", attributes={"ygg.count": 2}):
        pass
    with pytest.raises(ValueError), telemetry.span(tracer, "broken"):
        raise ValueError("patient Rossi, 1961")
    ok, broken = exporter.get_finished_spans()
    assert dict(ok.attributes or {}) == {"ygg.count": 2}
    assert ok.status.status_code.name == "UNSET"
    assert dict(broken.attributes or {}) == {"error.type": "ValueError"}
    assert broken.status.status_code.name == "ERROR"
    assert broken.status.description is None
    assert not broken.events
    assert "Rossi" not in broken.to_json()


def test_error_type_names_the_class() -> None:
    assert telemetry.error_type(KeyError("x")) == "KeyError"
    assert telemetry.error_type(TimeoutError()) == "TimeoutError"


def test_configure_is_off_without_an_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    assert telemetry.configure(service="t", version="0", endpoint=None) is False
    assert telemetry.configure(service="t", version="0", endpoint="") is False
    monkeypatch.setenv("OTEL_SDK_DISABLED", "true")
    assert telemetry.configure(service="t", version="0", endpoint="http://c:4318") is False
