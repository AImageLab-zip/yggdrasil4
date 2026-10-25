"""Checks annotation payloads against the contracts before they are sealed and posted.

The server stores payloads as ciphertext and cannot check them, so a processor validates what it
writes: the payload against ``urn:ygg:schema:annotation:payload:1`` and its body against the body
schema of the annotation's type (``urn:ygg:schema:types:<type>:body:<major>``). The schemas ship in
the package (``schemas/``, copied from the repository's ``specs/`` by ``make gen``).
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from functools import cache
from importlib import resources
from typing import TYPE_CHECKING, Any

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError, best_match
from referencing import Registry, Resource

if TYPE_CHECKING:
    from importlib.resources.abc import Traversable

__all__ = ["PayloadError", "body_schema_id", "known_types", "validate_payload"]

PAYLOAD_SCHEMA = "urn:ygg:schema:annotation:payload:1"


class PayloadError(ValueError):
    """An annotation payload that its type's schema refuses, or of a type this SDK does not
    know."""


def _files(directory: Traversable) -> list[Traversable]:
    found: list[Traversable] = []
    for entry in directory.iterdir():
        if entry.is_dir():
            found.extend(_files(entry))
        elif entry.name.endswith(".schema.json"):
            found.append(entry)
    return found


@cache
def _schemas() -> dict[str, dict[str, Any]]:
    root = resources.files(__package__ or "yggdrasil_processor") / "schemas"
    schemas: dict[str, dict[str, Any]] = {}
    for file in _files(root):
        schema = json.loads(file.read_text(encoding="utf-8"))
        schemas[str(schema["$id"])] = schema
    return schemas


@cache
def _registry() -> Registry[Any]:
    return Registry().with_resources(
        (schema_id, Resource.from_contents(schema)) for schema_id, schema in _schemas().items()
    )


@cache
def _validator(schema_id: str) -> Draft202012Validator:
    return Draft202012Validator(_schemas()[schema_id], registry=_registry())


def body_schema_id(type_ref: str) -> str:
    """``ygg.value.number@1`` → ``urn:ygg:schema:types:ygg.value.number:body:1``."""
    name, _, major = type_ref.rpartition("@")
    if not name or not major.isdigit():
        raise PayloadError(f"{type_ref!r} is not a type reference (<type id>@<major>)")
    return f"urn:ygg:schema:types:{name}:body:{major}"


def known_types() -> list[str]:
    """The annotation types whose bodies this SDK checks, as ``<type id>@<major>``."""
    prefix, suffix = "urn:ygg:schema:types:", ":body:"
    return sorted(
        f"{name}@{major}"
        for schema_id in _schemas()
        if schema_id.startswith(prefix)
        for name, _, major in [schema_id.removeprefix(prefix).rpartition(suffix)]
    )


def _problem(error: ValidationError, where: str) -> str:
    pointer = "".join(f"/{part}" for part in error.absolute_path)
    return f"{where}{pointer}: {error.message}"


def validate_payload(type_ref: str, payload: Mapping[str, Any], what: str = "the payload") -> None:
    """Raises :class:`PayloadError` unless ``payload`` (``{body, selector?}``) is valid for
    ``type_ref``; the message names the first problem's JSON pointer."""
    schema_id = body_schema_id(type_ref)
    if schema_id not in _schemas():
        raise PayloadError(
            f"{what}: no body schema for the annotation type {type_ref} in this SDK "
            f"(it knows {', '.join(known_types())}); upgrade yggdrasil-processor"
        )
    document = dict(payload)
    error = best_match(_validator(PAYLOAD_SCHEMA).iter_errors(document))
    if error is not None:
        raise PayloadError(f"{what} is not a valid annotation payload: {_problem(error, '')}")
    error = best_match(_validator(schema_id).iter_errors(document["body"]))
    if error is not None:
        raise PayloadError(f"{what} is not a valid {type_ref} body: {_problem(error, 'body')}")


ANNOTATION_LOG_SCHEMA = "urn:ygg:schema:annotation-log:1"


def validate_annotation_log(batch: Any, what: str = "the log batch") -> None:
    """Raises :class:`PayloadError` unless ``batch`` is a valid process log batch
    (``urn:ygg:schema:annotation-log:1``, contracts 1.37.0)."""
    error = best_match(_validator(ANNOTATION_LOG_SCHEMA).iter_errors(batch))
    if error is not None:
        raise PayloadError(f"{what} is not a valid process log batch: {_problem(error, '')}")


def annotation_log_schema() -> bytes:
    """The process log's schema file, byte for byte, which exports copy into archives."""
    root = resources.files(__package__ or "yggdrasil_processor") / "schemas"
    return (root / "annotation-log" / "v1.schema.json").read_bytes()
