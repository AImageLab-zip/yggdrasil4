"""Yggdrasil 4 processor SDK.

A processor is one function that takes a :class:`Job`; ``ygg-processor run module:function``
claims jobs, decrypts their inputs, calls it, and seals, uploads and posts what it adds. An
interactive processor is a handler of :class:`Session` messages instead;
``ygg-processor serve module:handler`` answers each session's messages with it, live
dictation included (:func:`transcription_handler`).
"""

from importlib.metadata import PackageNotFoundError, version

from .job import (
    Annotation,
    Asset,
    DerivedSeries,
    Entity,
    InputLabelmap,
    Job,
    JobCancelled,
    metadata_only,
)
from .labelmap import Geometry, read_labelmap, write_labelmap
from .payloads import PayloadError, validate_payload
from .runner import Runner
from .session import AudioChunk, Message, Prompt, Session, transcription_handler

try:
    # The release workflow sets it from the `sdk-v*` tag (.github/workflows/sdk-release.yml).
    __version__ = version("yggdrasil-processor")
except PackageNotFoundError:  # pragma: no cover (imported from a source tree, not installed)
    __version__ = "0.0.0"

__all__ = [
    "Annotation",
    "Asset",
    "AudioChunk",
    "DerivedSeries",
    "Entity",
    "Geometry",
    "InputLabelmap",
    "Job",
    "JobCancelled",
    "Message",
    "PayloadError",
    "Prompt",
    "Runner",
    "Session",
    "__version__",
    "metadata_only",
    "read_labelmap",
    "transcription_handler",
    "validate_payload",
    "write_labelmap",
]
