"""The public JSON Schemas in `specs/` and the built-in plugin descriptors in `plugins/`.

Both are read from the repository, so a deployment ships `specs/` and `plugins/modality-*/` next
to the API. Ajv validates the same schema files in TypeScript; both must agree on every fixture.
"""

import functools
import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

REPOSITORY = Path(__file__).resolve().parents[4]
SPECS_DIR = REPOSITORY / "specs"
PLUGINS_DIR = REPOSITORY / "plugins"

MANIFEST = "urn:ygg:schema:manifest:1"
MODALITY_DESCRIPTOR = "urn:ygg:schema:modality:descriptor:1"
DEID_RECEIPT = "urn:ygg:schema:deid:receipt:1"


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


@functools.cache
def modality_descriptors() -> dict[str, Any]:
    """The built-in modality descriptors (`plugins/modality-*/descriptor.json`) by `id@major`."""
    check = validator(MODALITY_DESCRIPTOR)
    descriptors: dict[str, Any] = {}
    for path in sorted(PLUGINS_DIR.glob("modality-*/descriptor.json")):
        descriptor = json.loads(path.read_text(encoding="utf-8"))
        if errors := [error.message for error in check.iter_errors(descriptor)]:
            raise RuntimeError(f"{path} is not a valid modality descriptor: {errors}")
        descriptors[f"{descriptor['id']}@{descriptor['version'].split('.')[0]}"] = descriptor
    if not descriptors:
        raise RuntimeError(f"No modality descriptors under {PLUGINS_DIR}")
    return descriptors


def builtin_annotation_type(ref: str) -> bool:
    """Whether a type ref such as `ygg.value.number@1` has a body schema in `specs/types/`."""
    plugin, _, major = ref.partition("@")
    return f"urn:ygg:schema:types:{plugin}:body:{major}" in _registry()[1]
