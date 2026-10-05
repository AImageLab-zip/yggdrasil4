"""Yggdrasil 4 processor SDK.

A processor is one function that takes a :class:`Job`; ``ygg-processor run module:function``
claims jobs, decrypts their inputs, calls it, and seals, uploads and posts what it adds.
"""

from .job import Annotation, Asset, Entity, Job, JobCancelled
from .labelmap import Geometry, read_labelmap, write_labelmap
from .runner import Runner

__version__ = "0.1.0"

__all__ = [
    "Annotation",
    "Asset",
    "Entity",
    "Geometry",
    "Job",
    "JobCancelled",
    "Runner",
    "__version__",
    "read_labelmap",
    "write_labelmap",
]
