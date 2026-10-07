"""The Yggdrasil Native Export (``specs/export/native-v1.md``): export parameters, archive paths,
W3C Web Annotation-shaped annotation documents, and the dataset card.

Everything here is a pure function of decrypted inputs, so a worker that writes a part again
under a new lease writes the same bytes.
"""

from __future__ import annotations

import json
import re
import uuid
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

from ..job import input_suffix

__all__ = [
    "ATTRIBUTION",
    "FORMAT",
    "FORMAT_VERSION",
    "SUPPORTED_FORMATS",
    "Names",
    "ParameterError",
    "Parameters",
    "annotation_document",
    "asset_references",
    "card_markdown",
    "dumps",
    "uuid7_time",
]

FORMAT = "yggdrasil-native-export"
FORMAT_VERSION = 1
ATTRIBUTION = "Yggdrasil by AImageLab"
SUPPORTED_FORMATS = frozenset({"ygg-native"})
"""The formats this worker writes (WP-54g adds tables and NIfTI labelmaps)."""

_STATUSES = ("draft", "submitted", "accepted", "rejected", "proposal")
_LOCAL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}\Z")
_UNSAFE = re.compile(r"[^A-Za-z0-9._ -]+")
_MAX_SEGMENT = 64
_ENCODING_SUFFIXES = {"nifti+gzip": ".nii.gz", "nifti": ".nii", "nifti+zstd": ".nii.zst"}
_MOTIVATIONS = {
    "ygg.classification": "classifying",
    "ygg.value": "describing",
    "ygg.geometry": "tagging",
    "ygg.segmentation": "tagging",
}


class ParameterError(ValueError):
    """The export's parameters do not follow ``specs/export/parameters-v1``."""


def dumps(document: Any) -> bytes:
    """JSON as the archive stores it: UTF-8, two-space indents, keys in the order given."""
    return (json.dumps(document, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def uuid7_time(value: str) -> datetime:
    """The creation time a UUIDv7 carries (its first 48 bits, Unix milliseconds)."""
    milliseconds = uuid.UUID(value).int >> 80
    return datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=milliseconds)


def _text(value: Any, name: str, limit: int) -> str:
    if not isinstance(value, str) or not value or len(value) > limit:
        raise ParameterError(f"{name} is a string of 1 to {limit} characters")
    return value


def _local_ids(value: Any, name: str) -> list[str]:
    if not isinstance(value, list) or not all(
        isinstance(item, str) and _LOCAL_ID.match(item) for item in value
    ):
        raise ParameterError(f"{name} is a list of local IDs")
    if len(set(value)) != len(value):
        raise ParameterError(f"{name} lists an ID twice")
    return list(value)


@dataclass(frozen=True)
class Parameters:
    """The admin's choices, sealed as the export's ``export-parameters`` object."""

    formats: list[str]
    names: str = "ids"
    """``ids`` or ``pseudonyms``: how patient, study and series folders are named."""
    tasks: list[dict[str, Any]] = field(default_factory=list)
    """The tasks (and labels) the admin selected, for the manifest and the card."""
    statuses: list[str] = field(default_factory=list)
    licence: dict[str, str] | None = None
    card: dict[str, str] = field(default_factory=dict)

    @classmethod
    def parse(cls, raw: Any) -> Parameters:
        if not isinstance(raw, dict):
            raise ParameterError("the parameters are a JSON object")
        known = {"formats", "names", "tasks", "statuses", "licence", "card"}
        if unknown := sorted(set(raw) - known):
            raise ParameterError(f"unknown parameters: {', '.join(unknown)}")
        formats = _local_ids(raw.get("formats"), "formats")
        if not formats:
            raise ParameterError("formats lists at least one format")
        names = raw.get("names", "ids")
        if names not in ("ids", "pseudonyms"):
            raise ParameterError("names is ids or pseudonyms")
        tasks: list[dict[str, Any]] = []
        raw_tasks = raw.get("tasks", [])
        if not isinstance(raw_tasks, list):
            raise ParameterError("tasks is a list")
        for item in raw_tasks:
            if not isinstance(item, dict) or set(item) - {"task", "labels"}:
                raise ParameterError("each task is {task, labels}")
            task: dict[str, Any] = {"task": _local_ids([item.get("task")], "task")[0]}
            if "labels" in item:
                task["labels"] = _local_ids(item["labels"], "labels")
            tasks.append(task)
        statuses = raw.get("statuses", [])
        if not isinstance(statuses, list) or any(s not in _STATUSES for s in statuses):
            raise ParameterError(f"statuses lists some of {', '.join(_STATUSES)}")
        licence = raw.get("licence")
        if licence is not None:
            if not isinstance(licence, dict) or set(licence) - {"name", "spdx", "url"}:
                raise ParameterError("licence is {name, spdx, url}")
            licence = {
                key: _text(licence.get(key), f"licence.{key}", 2000)
                for key in ("name", "spdx", "url")
                if key in licence or key == "name"
            }
        card = raw.get("card", {})
        limits = {"title": 200, "summary": 10_000, "protocol": 200_000, "notes": 200_000}
        if not isinstance(card, dict) or set(card) - set(limits):
            raise ParameterError(f"card holds {', '.join(limits)}")
        card = {key: _text(value, f"card.{key}", limits[key]) for key, value in card.items()}
        return cls(formats, names, tasks, list(statuses), licence, card)


def safe_segment(text: Any) -> str | None:
    """A path segment made from metadata text, or None when nothing usable is left."""
    if not isinstance(text, str):
        return None
    cleaned = _UNSAFE.sub("_", text).strip(" .")[:_MAX_SEGMENT].strip(" .")
    if not cleaned:
        return None
    if cleaned.lower().endswith(".json"):
        cleaned += "_"
    return cleaned


def _study_name(meta: Mapping[str, Any]) -> str | None:
    for key in ("label", "timepoint", "date"):
        if (name := safe_segment(meta.get(key))) is not None:
            return name
    return None


def _series_name(meta: Mapping[str, Any]) -> str | None:
    for key in ("sequence", "description"):
        if (name := safe_segment(meta.get(key))) is not None:
            return name
    return None


@dataclass
class _Node:
    id: str
    parent: str | None
    wanted: str | None
    name: str = ""


class Names:
    """Folder names of patients, studies and series under ``data/``.

    With ``ids`` every folder is the entity's ID. With ``pseudonyms`` a patient's folder is its
    pseudonym, a study's its label, timepoint or date, a series' its sequence or description,
    each the ID when the metadata has none. Siblings that would share a name get ``_<id>``
    appended, all of them, so the result does not depend on the order entities arrive in."""

    def __init__(self, scheme: str) -> None:
        self.scheme = scheme
        self._nodes: dict[str, _Node] = {}
        self._kinds: dict[str, str] = {}

    def add(self, kind: str, entity_id: str, parent: str | None, meta: Mapping[str, Any]) -> None:
        wanted = None
        if self.scheme == "pseudonyms":
            if kind == "patient":
                wanted = safe_segment(meta.get("pseudonym"))
            elif kind == "study":
                wanted = _study_name(meta)
            else:
                wanted = _series_name(meta)
        self._nodes[entity_id] = _Node(entity_id, parent, wanted)
        self._kinds[entity_id] = kind

    def finish(self) -> None:
        groups: dict[tuple[str, str | None], list[_Node]] = {}
        for node in self._nodes.values():
            groups.setdefault((self._kinds[node.id], node.parent), []).append(node)
        for siblings in groups.values():
            taken = Counter(node.wanted or node.id for node in siblings)
            for node in siblings:
                base = node.wanted or node.id
                node.name = base if taken[base] == 1 or base == node.id else f"{base}_{node.id}"

    def kind(self, entity_id: str) -> str | None:
        return self._kinds.get(entity_id)

    def folder(self, entity_id: str) -> str:
        """``data/<patient>[/<study>[/<series>]]``. An entity whose parent is not exported sits
        under ``data/_unlisted/<the parent's ID>``, as does an unknown entity under its own."""
        node = self._nodes.get(entity_id)
        if node is None:
            return f"data/_unlisted/{entity_id}"
        parts = [node.name]
        while node.parent is not None:
            parent = self._nodes.get(node.parent)
            if parent is None:
                parts += [node.parent, "_unlisted"]
                break
            parts.append(parent.name)
            node = parent
        return "data/" + "/".join(reversed(parts))

    def series_folder(self, series_id: str) -> str:
        return self.folder(series_id)


def asset_suffix(meta: Mapping[str, Any] | None, encoding: str | None = None) -> str:
    """An asset's file suffix: from its metadata, or from the encoding the annotation body that
    references it names (a processor's labelmap has no metadata of its own)."""
    if meta:
        return input_suffix(meta)
    if encoding is not None:
        return _ENCODING_SUFFIXES.get(encoding, ".bin")
    return ".bin"


def asset_references(body: Any) -> dict[str, str | None]:
    """Asset IDs an annotation body references (an ``asset`` member of any object), each with
    the ``encoding`` beside it, if any."""
    found: dict[str, str | None] = {}

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            asset = value.get("asset")
            if isinstance(asset, str):
                encoding = value.get("encoding")
                found[asset] = encoding if isinstance(encoding, str) else None
            for item in value.values():
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(body)
    return found


def _creator(actor: Mapping[str, Any]) -> dict[str, Any]:
    if actor.get("kind") == "processor":
        return {
            "id": f"urn:ygg:processor:{actor.get('id')}",
            "type": "Software",
            "name": actor.get("id"),
            "softwareVersion": actor.get("version"),
        }
    return {"id": f"urn:uuid:{actor.get('id')}", "type": "Person"}


def annotation_document(
    envelope: Mapping[str, Any],
    payload: Mapping[str, Any],
    *,
    target_path: str | None,
    assets: Mapping[str, str],
) -> dict[str, Any]:
    """One annotation revision as W3C Web Annotation-shaped JSON (native-v1 §4)."""
    annotation_type = str(envelope["type"])
    family = ".".join(annotation_type.split("@")[0].split(".")[:2])
    target = envelope["target"]
    target_out: dict[str, Any] = {
        "id": f"urn:uuid:{target['id']}",
        "kind": target["kind"],
    }
    if target_path is not None:
        target_out["source"] = target_path
    if "selector" in payload:
        target_out["selector"] = payload["selector"]
    document: dict[str, Any] = {
        "@context": "http://www.w3.org/ns/anno.jsonld",
        "id": f"urn:uuid:{envelope['id']}",
        "type": "Annotation",
        "motivation": _MOTIVATIONS.get(family, "describing"),
        "created": envelope["created"],
    }
    if "modified" in envelope:
        document["modified"] = envelope["modified"]
    document.update(
        {
            "creator": _creator(envelope["provenance"]["actor"]),
            "body": {
                "type": "Dataset",
                "format": "application/json",
                "conformsTo": annotation_type,
                "value": payload["body"],
            },
            "target": target_out,
            "task": envelope["task"],
            "status": envelope["status"],
            "revision": envelope["revision"],
            "provenance": envelope["provenance"],
        }
    )
    if assets:
        document["assets"] = [{"id": key, "path": assets[key]} for key in sorted(assets)]
    return document


def card_markdown(card: Mapping[str, Any]) -> bytes:
    """``dataset-card.md`` from the card's JSON document."""
    counts = card["counts"]
    lines = [f"# {card['title']}", ""]
    if summary := card.get("summary"):
        lines += [summary, ""]
    lines += [
        f"Yggdrasil Native Export `{card['export']}` of project `{card['project']['slug']}` "
        f"({card['project']['title']}), created {card['created']}.",
        "",
        "## Contents",
        "",
        "| Item | Count |",
        "| --- | --- |",
    ]
    for key, label in (
        ("patients", "Patients"),
        ("studies", "Studies"),
        ("series", "Series"),
        ("assets", "Image files"),
        ("annotations", "Annotations"),
        ("derivedAssets", "Annotation files (masks)"),
    ):
        lines.append(f"| {label} | {counts[key]} |")
    lines += ["", "## Modalities", ""]
    lines += [f"- `{m['plugin']}`: {m['series']} series" for m in card["modalities"]] or ["- None"]
    lines += ["", "## De-identification", ""]
    if card["deidentification"]:
        for profile in card["deidentification"]:
            options = ", ".join(profile["options"]) or "no options"
            tool = profile["tool"]
            line = (
                f"- Profile `{profile['profile']['id']}` version {profile['profile']['version']} "
                f"({options}), {tool['name']} {tool['version']}: {profile['series']} series"
            )
            if standard := profile.get("standard"):
                line += f"; {standard['name']} {standard['edition']}"
            lines.append(line)
        flags = card.get("riskFlags") or {}
        if flags:
            lines += ["", "Risk flags the de-identification could not remove:", ""]
            lines += [f"- `{flag}`: {count} series" for flag, count in flags.items()]
    else:
        lines.append("- No de-identification receipts among the exported series.")
    protocol = card["annotationProtocol"]
    lines += ["", "## Annotation protocol", ""]
    if protocol["tasks"]:
        for task in protocol["tasks"]:
            labels = ", ".join(f"{label['name']} (`{label['id']}`)" for label in task["labels"])
            line = f"- **{task['name']}** (`{task['task']}`, `{task['type']}`): "
            line += f"{task['annotations']} annotations"
            if labels:
                line += f"; labels: {labels}"
            lines.append(line)
    else:
        lines.append("- No annotations exported.")
    if protocol["statuses"]:
        lines += ["", "Statuses: " + ", ".join(f"`{s}`" for s in protocol["statuses"]) + "."]
    if text := protocol.get("text"):
        lines += ["", "### Protocol", "", text]
    lines += ["", "## Licence", ""]
    licence = card.get("licence")
    if licence:
        line = licence["name"]
        if spdx := licence.get("spdx"):
            line += f" (`{spdx}`)"
        if url := licence.get("url"):
            line += f": <{url}>"
        lines.append(line)
    else:
        lines.append("Not stated.")
    if notes := card.get("notes"):
        lines += ["", "## Notes", "", notes]
    lines += ["", "---", "", card["attribution"], ""]
    return "\n".join(lines).encode("utf-8")


def modalities(counts: Mapping[str, int]) -> list[dict[str, Any]]:
    return [{"plugin": plugin, "series": counts[plugin]} for plugin in sorted(counts)]


def deid_profiles(receipts: Iterable[tuple[str, int]]) -> list[dict[str, Any]]:
    """The distinct receipts (as canonical JSON, without risk flags) with their series counts."""
    out = []
    for text, count in sorted(receipts):
        receipt = json.loads(text)
        receipt["series"] = count
        out.append(receipt)
    return out
