"""The public JSON Schemas in `specs/`, loaded for validation with `jsonschema`.

The schema files are read from the repository's `specs/` directory, which a deployment ships next
to the API. Ajv validates the same files in TypeScript; both must agree on every fixture.
"""

import functools
import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

SPECS_DIR = Path(__file__).resolve().parents[4] / "specs"

MANIFEST = "urn:ygg:schema:manifest:1"


@functools.cache
def _registry() -> tuple[Registry[Any], dict[str, Any]]:
    schemas: dict[str, Any] = {}
    for path in sorted(SPECS_DIR.rglob("*.schema.json")):
        if {"node_modules", "fixtures", "templates"} & set(path.relative_to(SPECS_DIR).parts):
            continue
        schema = json.loads(path.read_text(encoding="utf-8"))
        schemas[schema["$id"]] = schema
    if MANIFEST not in schemas:
        raise RuntimeError(f"No contract schemas under {SPECS_DIR}")
    registry: Registry[Any] = Registry().with_resources(
        (schema_id, Resource.from_contents(schema)) for schema_id, schema in schemas.items()
    )
    return registry, schemas


@functools.cache
def validator(schema_id: str) -> Draft202012Validator:
    """A validator for the schema with this `$id` (formats are never asserted)."""
    registry, schemas = _registry()
    return Draft202012Validator(schemas[schema_id], registry=registry)
