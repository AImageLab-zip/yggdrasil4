"""Payload validation (WP-64): the schemas ship in the package, byte for byte the contracts', and
every built-in type's body is checked."""

from __future__ import annotations

import json
from importlib import resources
from pathlib import Path
from typing import Any

import pytest

from yggdrasil_processor.payloads import (
    PayloadError,
    body_schema_id,
    known_types,
    validate_payload,
)

SPECS = Path(__file__).resolve().parents[3] / "specs"
ASSET = "0190a000-0000-7000-8000-000000000000"
PACKAGED = resources.files("yggdrasil_processor") / "schemas"


def _packaged(relative: str) -> bytes:
    file = PACKAGED
    for part in relative.split("/"):
        file = file / part
    return file.read_bytes()


def test_the_packaged_schemas_are_the_contracts() -> None:
    """`make gen` copies them; the installed package (CI installs the wheel) carries each."""
    wanted = [
        "common/v1.schema.json",
        "annotation/payload-v1.schema.json",
        "annotation/selectors-v1.schema.json",
        *(str(p.relative_to(SPECS)) for p in sorted(SPECS.glob("types/*/body-v*.schema.json"))),
    ]
    assert len(wanted) > 10
    for relative in wanted:
        assert _packaged(relative) == (SPECS / relative).read_bytes(), relative
    names = {p.parent.name for p in SPECS.glob("types/*/body-v1.schema.json")}
    assert {t.split("@")[0] for t in known_types()} == names


def test_every_body_fixture_gets_the_contracts_verdict() -> None:
    """The fixtures under specs/fixtures/types/<type>/body-v1 (valid and invalid)."""
    checked = 0
    for verdict in sorted(SPECS.glob("fixtures/types/*/body-v1/*")):
        type_ref = f"{verdict.parent.parent.name}@1"
        for fixture in sorted(verdict.glob("*.json")):
            body: Any = json.loads(fixture.read_text(encoding="utf-8"))
            payload = {"body": body}
            if verdict.name == "valid":
                validate_payload(type_ref, payload)
            elif isinstance(body, dict):
                with pytest.raises(PayloadError):
                    validate_payload(type_ref, payload)
            checked += 1
    assert checked > 20


def test_problems_are_named() -> None:
    with pytest.raises(PayloadError, match=r"output 'n' is not a valid ygg.value.number@1 body"):
        validate_payload("ygg.value.number@1", {"body": {"value": "7"}}, "output 'n'")
    with pytest.raises(PayloadError, match=r"body/segments/0/value: 0 is less than"):
        validate_payload(
            "ygg.segmentation.labelmap@1",
            {
                "body": {
                    "mask": {"asset": ASSET, "encoding": "nifti+gzip"},
                    "segments": [{"value": 0, "label": "liver"}],
                }
            },
        )
    with pytest.raises(PayloadError, match="not a valid annotation payload"):
        validate_payload("ygg.value.text@1", {"body": {"text": "x"}, "extra": 1})
    with pytest.raises(PayloadError, match=r"no body schema for the annotation type acme\.x@1"):
        validate_payload("acme.x@1", {"body": {}})
    with pytest.raises(PayloadError, match="not a type reference"):
        body_schema_id("ygg.value.text")
    validate_payload("ygg.value.text@1", {"body": {"text": "fine"}})
