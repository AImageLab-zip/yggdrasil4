"""The export worker (``ygg-export-worker``): packages a project's exports as the Yggdrasil
Native Export (``specs/export/native-v1.md``), streaming each granted object into numbered ZIP64
parts uploaded to the host's export storage or written to the worker's own.

Install the SDK with the ``export`` extra; register :data:`DESCRIPTOR`'s exact bytes.
"""

from .worker import DESCRIPTOR, ExportFailure, ExportWorker, WorkerSettings
from .zipstream import ZipStream

__all__ = ["DESCRIPTOR", "ExportFailure", "ExportWorker", "WorkerSettings", "ZipStream"]
