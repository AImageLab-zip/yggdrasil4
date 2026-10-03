"""Validates every fixture and template against its schema with `jsonschema`.

tests/fixtures.test.ts asserts the same verdicts with Ajv, so both languages agree on every fixture.
"""

import json
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

SPECS = Path(__file__).resolve().parents[1]


def _load(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


SCHEMA_FILES = sorted(
    p
    for p in SPECS.rglob("*.schema.json")
    if not {"node_modules", "fixtures", "templates"} & set(p.relative_to(SPECS).parts)
)
SCHEMAS: dict[str, dict[str, Any]] = {
    schema["$id"]: schema for schema in (_load(p) for p in SCHEMA_FILES)
}
REGISTRY: Registry[Any] = Registry().with_resources(
    (id_, Resource.from_contents(schema)) for id_, schema in SCHEMAS.items()
)


def _cases() -> list[tuple[str, str, bool]]:
    cases = []
    for verdict_dir in sorted(SPECS.glob("fixtures/**/valid")) + sorted(
        SPECS.glob("fixtures/**/invalid")
    ):
        schema_path = verdict_dir.parent.relative_to(SPECS / "fixtures")
        schema_id = _load(SPECS / f"{schema_path}.schema.json")["$id"]
        for fixture in sorted(verdict_dir.glob("*.json")):
            relative = str(fixture.relative_to(SPECS))
            cases.append((schema_id, relative, verdict_dir.name == "valid"))
    for template in sorted(SPECS.glob("templates/*.json")):
        cases.append(("urn:ygg:schema:manifest:1", str(template.relative_to(SPECS)), True))
    return sorted(cases, key=lambda case: case[1])


CASES = _cases()


@pytest.mark.parametrize("schema_id", sorted(SCHEMAS))
def test_schema_is_valid_2020_12(schema_id: str) -> None:
    Draft202012Validator.check_schema(SCHEMAS[schema_id])


@pytest.mark.parametrize(("schema_id", "file", "valid"), CASES, ids=[c[1] for c in CASES])
def test_fixture(schema_id: str, file: str, valid: bool) -> None:
    validator = Draft202012Validator(SCHEMAS[schema_id], registry=REGISTRY)
    instance = _load(SPECS / file)
    errors = [f"{list(e.absolute_path)}: {e.message}" for e in validator.iter_errors(instance)]
    if valid:
        assert errors == []
    else:
        assert errors, f"{file} should be invalid"
